import { getSession, setSession, clearSession } from './state.js';
import { getOrCreateUser, deductToken, logImage, logViolation, addWarning, banUser } from './db.js';
import { editImage, moderateText, buildPrompt } from './openai.js';

const WARNING_LIMIT = Number(process.env.WARNING_LIMIT) || 3;
const MAX_PHOTO_MB = Number(process.env.MAX_PHOTO_MB) || 5;

const STYLES = ['واقع‌گرایانه', 'کارتونی', 'آبرنگ', 'مینیمال', 'سینمایی'];

// map فارسی → انگلیسی برای prompt
const STYLE_EN = {
  'واقع‌گرایانه': 'realistic',
  کارتونی: 'cartoon',
  آبرنگ: 'watercolor',
  مینیمال: 'minimalist',
  سینمایی: 'cinematic',
};

export async function handleImageFlow(api, update) {
  const msg = update.message;
  const cb = update.callback_query;
  const from = msg?.from ?? cb?.from;
  const chatId = msg?.chat?.id ?? cb?.message?.chat?.id;

  if (!from || !chatId) return false;

  const user = getOrCreateUser(from.id, from.first_name);
  const session = getSession(from.id);

  // ---------- کاربر بن شده ----------
  if (user.banned) {
    await api('sendMessage', { chat_id: chatId, text: '⛔ حساب شما به دلیل تخلف مسدود شده است.' });
    return true;
  }

  // ---------- callback های مربوط به این فلو ----------
  if (cb) {
    const data = cb.data;

    if (data === 'make_image') {
      if (user.tokens <= 0) {
        await api('sendMessage', { chat_id: chatId, text: '❌ توکن کافی نداری.\nبا دعوت دوستان یا خرید پلن، توکن بگیر.' });
        return true;
      }
      setSession(from.id, { step: 'img:photo' });
      await api('sendMessage', {
        chat_id: chatId,
        text: `📸 عکس محصول یا تصویر خودت رو بفرست.\n\nمحدودیت حجم: ${MAX_PHOTO_MB} مگابایت\nتوکن‌های باقی‌مانده: ${user.tokens}`,
      });
      return true;
    }

    if (data === 'format_story' || data === 'format_square') {
      if (session.step !== 'img:format') return false;
      const format = data === 'format_story' ? 'story' : 'square';
      setSession(from.id, { ...session, step: 'img:prompt_type', format });
      await api('sendMessage', {
        chat_id: chatId,
        text: 'حالا می‌خوای چطور prompt بدی؟',
        reply_markup: {
          inline_keyboard: [
            [{ text: '✍️ خودم prompt می‌نویسم', callback_data: 'prompt_own' }],
            [{ text: '🤖 کمکم کن', callback_data: 'prompt_guided' }],
          ],
        },
      });
      return true;
    }

    if (data === 'prompt_own') {
      if (session.step !== 'img:prompt_type') return false;
      setSession(from.id, { ...session, step: 'img:own_prompt' });
      await api('sendMessage', { chat_id: chatId, text: '📝 توضیح بده چه تغییری می‌خوای روی عکس اعمال بشه:' });
      return true;
    }

    if (data === 'prompt_guided') {
      if (session.step !== 'img:prompt_type') return false;
      setSession(from.id, { ...session, step: 'img:guided_style' });
      await api('sendMessage', {
        chat_id: chatId,
        text: '🎨 استایل مورد نظرت رو انتخاب کن:',
        reply_markup: {
          inline_keyboard: STYLES.map((s) => [{ text: s, callback_data: `style_${s}` }]),
        },
      });
      return true;
    }

    if (data.startsWith('style_')) {
      if (session.step !== 'img:guided_style') return false;
      const style = data.replace('style_', '');
      setSession(from.id, { ...session, step: 'img:guided_theme', style });
      await api('sendMessage', { chat_id: chatId, text: '🌈 تم یا حال‌وهوای عکس رو توضیح بده:\n\nمثال: روشن و تابستانی، تاریک و مرموز، مدرن و مینیمال' });
      return true;
    }

    if (data === 'img_regen') {
      if (session.step !== 'img:done' || !session.fileId || !session.lastPrompt) {
        await api('sendMessage', { chat_id: chatId, text: '❌ اطلاعات تصویر قبلی موجود نیست.' });
        return true;
      }
      if (user.tokens <= 0) {
        await api('sendMessage', { chat_id: chatId, text: '❌ توکن کافی نداری.' });
        return true;
      }
      await processImage(api, chatId, from, session, { prompt: session.lastPrompt });
      return true;
    }

    if (data === 'img_new') {
      if (user.tokens <= 0) {
        await api('sendMessage', { chat_id: chatId, text: '❌ توکن کافی نداری.' });
        return true;
      }
      setSession(from.id, { step: 'img:photo' });
      await api('sendMessage', {
        chat_id: chatId,
        text: `📸 عکس جدید رو بفرست.\n\nمحدودیت حجم: ${MAX_PHOTO_MB} مگابایت\nتوکن‌های باقی‌مانده: ${user.tokens}`,
      });
      return true;
    }

    return false;
  }

  // ---------- پیام‌های متنی ----------
  if (msg) {
    if (session.step === 'img:guided_theme') {
      const theme = msg.text;
      setSession(from.id, { ...session, step: 'img:guided_extra', theme });
      await api('sendMessage', {
        chat_id: chatId,
        text: 'متن یا لوگوی خاصی می‌خوای روی عکس باشه؟\n(اگه نه، عبارت «خیر» رو بفرست)',
      });
      return true;
    }

    if (session.step === 'img:guided_extra') {
      const extra = msg.text?.toLowerCase() === 'خیر' ? '' : msg.text;
      await processImage(api, chatId, from, session, { style: STYLE_EN[session.style], theme: session.theme, extra });
      return true;
    }

    if (session.step === 'img:own_prompt') {
      const prompt = msg.text;
      const mod = await moderateText(prompt);
      if (mod.flagged) {
        await handleViolation(api, chatId, from, 'text', prompt);
        return true;
      }
      await processImage(api, chatId, from, session, { prompt });
      return true;
    }
  }

  // ---------- عکس ----------
  if (msg?.photo && session.step === 'img:photo') {
    const photo = msg.photo[msg.photo.length - 1];
    const fileSizeBytes = photo.file_size || 0;

    if (fileSizeBytes > MAX_PHOTO_MB * 1024 * 1024) {
      await api('sendMessage', { chat_id: chatId, text: `❌ حجم عکس بیشتر از ${MAX_PHOTO_MB} مگابایت هست. یه عکس کوچک‌تر بفرست.` });
      return true;
    }

    setSession(from.id, { ...session, step: 'img:format', fileId: photo.file_id });
    await api('sendMessage', {
      chat_id: chatId,
      text: '📐 فرمت خروجی رو انتخاب کن:',
      reply_markup: {
        inline_keyboard: [
          [{ text: '📱 استوری (9:16)', callback_data: 'format_story' }],
          [{ text: '⬛ مربع (1:1)', callback_data: 'format_square' }],
        ],
      },
    });
    return true;
  }

  return false;
}

async function processImage(api, chatId, from, session, promptData) {
  const token = process.env.BOT_TOKEN;
  const user = getOrCreateUser(from.id, from.first_name);

  if (user.tokens <= 0) {
    await api('sendMessage', { chat_id: chatId, text: '❌ توکن کافی نداری.' });
    clearSession(from.id);
    return;
  }

  setSession(from.id, { ...session, step: 'img:processing' });
  const waitMsg = await api('sendMessage', { chat_id: chatId, text: '⏳ در حال پردازش تصویر...' });

  try {
    const axios = (await import('axios')).default;

    // قدم ۱: گرفتن آدرس فایل از بله
    console.log('[STEP 1] getFile...');
    const { data: fileData } = await axios.post(
      `https://tapi.bale.ai/bot${token}/getFile`,
      { file_id: session.fileId },
      { timeout: 15000 },
    );
    const fileInfo = fileData.result;
    console.log('[STEP 1] OK — file_path:', fileInfo.file_path);

    // قدم ۲: دانلود خود فایل
    console.log('[STEP 2] downloading image...');
    const imgRes = await axios.get(
      `https://tapi.bale.ai/file/bot${token}/${fileInfo.file_path}`,
      { responseType: 'arraybuffer', timeout: 30000 },
    );
    const imageBuffer = Buffer.from(imgRes.data);
    console.log(`[STEP 2] OK — ${(imageBuffer.length / 1024).toFixed(1)} KB`);

    // قدم ۳: ساخت prompt
    let finalPrompt;
    if (promptData.prompt) {
      finalPrompt = promptData.prompt;
      console.log('[STEP 3] using own prompt:', finalPrompt);
    } else {
      console.log('[STEP 3] building prompt with GPT...');
      finalPrompt = await buildPrompt({ ...promptData, format: session.format });
      console.log('[STEP 3] OK — prompt:', finalPrompt);
    }

    // قدم ۴: تولید عکس با OpenAI
    const size = session.format === 'story' ? '1024x1536' : '1024x1024';
    console.log(`[STEP 4] calling gpt-image-1 (size=${size})...`);
    const resultBuffer = await editImage(imageBuffer, finalPrompt, size);
    console.log(`[STEP 4] OK — result: ${(resultBuffer.length / 1024).toFixed(1)} KB`);

    // کم کردن توکن + لاگ
    deductToken(from.id);
    logImage(from.id, finalPrompt, session.format);

    // حذف پیام انتظار
    await api('deleteMessage', { chat_id: chatId, message_id: waitMsg.message_id }).catch(() => {});

    // قدم ۵: ارسال نتیجه با دکمه‌ها
    console.log('[STEP 5] sending result photo...');
    const FormData = (await import('form-data')).default;
    const form = new FormData();
    form.append('chat_id', String(chatId));
    form.append('photo', resultBuffer, { filename: 'result.jpg', contentType: 'image/jpeg' });
    const freshUser = getOrCreateUser(from.id, from.first_name);
    form.append('caption', `✅ تصویر آماده شد!\n\nPrompt: ${finalPrompt}\n\nتوکن‌های باقی‌مانده: ${freshUser.tokens}`);
    form.append(
      'reply_markup',
      JSON.stringify({
        inline_keyboard: [
          [
            { text: '🔄 تولید مجدد', callback_data: 'img_regen' },
            { text: '🆕 عکس جدید', callback_data: 'img_new' },
          ],
          [{ text: '🏠 بازگشت به منو', callback_data: 'back_menu' }],
        ],
      }),
    );
    await axios.post(`https://tapi.bale.ai/bot${token}/sendPhoto`, form, {
      headers: form.getHeaders(),
      timeout: 30000,
    });
    console.log('[STEP 5] OK — done.');

    // ذخیره session برای regenerate
    setSession(from.id, {
      step: 'img:done',
      fileId: session.fileId,
      lastPrompt: finalPrompt,
      format: session.format,
    });
    return; // از finally رد شو، session رو نگه دار
  } catch (err) {
    console.error('[IMAGE FLOW ERROR]', err.message);
    console.error('[ERROR TYPE]', err.constructor?.name);
    console.error('[ERROR CAUSE]', err.cause?.message || err.cause || 'none');
    console.error('[ERROR CODE]', err.code || err.status || 'none');
    if (err.response?.data) console.error('[API RESPONSE]', JSON.stringify(err.response.data));
    await api('deleteMessage', { chat_id: chatId, message_id: waitMsg.message_id }).catch(() => {});
    await api('sendMessage', { chat_id: chatId, text: '❌ خطا در پردازش تصویر. دوباره امتحان کن.' });
    clearSession(from.id);
  }
}

async function handleViolation(api, chatId, from, type, detail) {
  logViolation(from.id, type, detail);
  const warnings = addWarning(from.id);
  clearSession(from.id);

  if (warnings >= WARNING_LIMIT) {
    banUser(from.id);
    await api('sendMessage', { chat_id: chatId, text: `⛔ حساب شما به دلیل ${warnings} تخلف مسدود شد.` });
  } else {
    await api('sendMessage', {
      chat_id: chatId,
      text: `⚠️ محتوای نامناسب شناسایی شد. (اخطار ${warnings} از ${WARNING_LIMIT})`,
    });
  }
}
