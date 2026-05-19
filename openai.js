import OpenAI, { toFile } from 'openai';

const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  timeout: 120_000,
});

// ویرایش عکس با OpenAI
export async function editImage(imageBuffer, prompt, size = '1024x1024') {
  const file = await toFile(imageBuffer, 'input.jpg', { type: 'image/jpeg' });
  const response = await client.images.edit({
    model: 'gpt-image-1',
    image: file,
    prompt,
    size,
  });
  return Buffer.from(response.data[0].b64_json, 'base64');
}

// بررسی محتوای متن
export async function moderateText(text) {
  const res = await client.moderations.create({
    model: 'omni-moderation-latest',
    input: text,
  });
  return res.results[0]; // { flagged: bool, categories: {...} }
}

// ساخت prompt هوشمند بر اساس پاسخ‌های کاربر
export async function buildPrompt({ style, theme, extra, format }) {
  const aspect = format === 'story' ? 'vertical 9:16' : 'square 1:1';
  const userInfo = [`Style: ${style}`, `Theme/mood: ${theme}`, extra ? `Extra: ${extra}` : '', `Aspect: ${aspect}`]
    .filter(Boolean)
    .join('\n');

  const res = await client.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [
      {
        role: 'system',
        content:
          'You are an expert at writing image-editing prompts. Based on user preferences, write a single concise English prompt for editing a product photo. Output only the prompt.',
      },
      { role: 'user', content: userInfo },
    ],
    max_tokens: 200,
  });
  return res.choices[0].message.content.trim();
}
