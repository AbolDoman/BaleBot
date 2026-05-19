import 'dotenv/config';
import axios from 'axios';
import FormData from 'form-data';

const TOKEN = process.env.BOT_TOKEN;
const API = `https://tapi.bale.ai/bot${TOKEN}`;

async function call(method, payload) {
  const { data } = await axios.post(`${API}/${method}`, payload);
  return data.result;
}

// عکس رو از سرور بله دانلود می‌کنه و به صورت Buffer برمی‌گردونه
async function downloadImage(fileId) {
  const fileInfo = await call('getFile', { file_id: fileId });
  const url = `https://tapi.bale.ai/file/bot${TOKEN}/${fileInfo.file_path}`;
  const res = await axios.get(url, { responseType: 'arraybuffer' });
  const buffer = Buffer.from(res.data);
  console.log(`[DOWNLOADED] ${(buffer.length / 1024).toFixed(1)} KB`);
  return buffer;
}

// Buffer رو به عنوان عکس می‌فرسته
async function sendPhoto(chatId, buffer, caption = '') {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('photo', buffer, { filename: 'result.jpg', contentType: 'image/jpeg' });
  if (caption) form.append('caption', caption);
  const { data } = await axios.post(`${API}/sendPhoto`, form, { headers: form.getHeaders() });
  return data.result;
}

async function handleUpdate(update) {
  const msg = update.message;
  if (!msg) return;

  const chatId = msg.chat.id;

  if (!msg.photo) {
    await call('sendMessage', { chat_id: chatId, text: 'یه عکس بفرست تا تستش کنیم!' });
    return;
  }

  // بزرگترین نسخه عکس
  const photo = msg.photo[msg.photo.length - 1];
  console.log(`\n[PHOTO] ${photo.width}x${photo.height} — ${(photo.file_size / 1024).toFixed(1)} KB`);

  // پیام انتظار
  const waitMsg = await call('sendMessage', { chat_id: chatId, text: '⏳ در حال پردازش...' });

  // دانلود عکس به Buffer (اینجاست که بعداً به OpenAI می‌دیم)
  const buffer = await downloadImage(photo.file_id);

  // شبیه‌سازی پردازش ۳ ثانیه‌ای
  await new Promise((r) => setTimeout(r, 3000));

  // حذف پیام انتظار
  await call('deleteMessage', { chat_id: chatId, message_id: waitMsg.message_id }).catch(() => {});

  // ارسال همون عکس (بعداً به جاش نتیجه OpenAI میاد)
  await sendPhoto(
    chatId,
    buffer,
    `✅ دریافت شد!\nابعاد: ${photo.width}×${photo.height}\nحجم: ${(photo.file_size / 1024).toFixed(1)} KB`,
  );

  console.log('[DONE] photo returned to user');
}

async function poll() {
  let offset = 0;
  console.log('Image test bot started. Send a photo...');

  while (true) {
    try {
      const updates = await call('getUpdates', { offset, timeout: 30 });
      for (const update of updates) {
        offset = update.update_id + 1;
        handleUpdate(update).catch((err) => console.error('error:', err.message));
      }
    } catch (err) {
      console.error('poll error:', err.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

poll();
