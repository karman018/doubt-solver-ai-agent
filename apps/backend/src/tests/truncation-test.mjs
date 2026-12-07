/**
 * Truncation diagnostic — compares models and prompt strategies.
 * Run: node src/tests/truncation-test.mjs
 */
import { config } from 'dotenv';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
config({ path: resolve(__dirname, '../../.env') });

const key = process.env.GEMINI_API_KEY;
if (!key || key === 'PASTE_NEW_KEY_HERE') { console.error('No key'); process.exit(1); }

const { GoogleGenAI } = await import('@google/genai');
const ai = new GoogleGenAI({ apiKey: key });

async function testStream(model, prompt, label) {
  console.log(`\n── ${label} [${model}] ──`);
  try {
    const stream = await ai.models.generateContentStream({
      model,
      contents: prompt,
      config: { temperature: 0.5, maxOutputTokens: 8192 }
    });
    let full = '', chunks = 0, finishReason = '';
    for await (const chunk of stream) {
      if (chunk.text) { full += chunk.text; chunks++; }
      if (chunk.candidates?.[0]?.finishReason) finishReason = chunk.candidates[0].finishReason;
    }
    console.log(`Chunks: ${chunks} | Length: ${full.length} | finishReason: ${finishReason || 'STOP'}`);
    console.log(`Law1:${full.toLowerCase().includes('first') ? 'Y' : 'N'} Law2:${full.toLowerCase().includes('second') ? 'Y' : 'N'} Law3:${full.toLowerCase().includes('third') ? 'Y' : 'N'}`);
    if (finishReason === 'RECITATION') console.log('  ⚠ RECITATION triggered — response truncated');
    if (full.length > 0) console.log(`  Last 80: ...${full.slice(-80)}`);
  } catch(e) { console.error('  Error:', e.message?.substring(0, 150)); }
}

const originalPrompt = "Explain all three Newton's laws with examples.";
const rephrased = `As a Class 12 Physics teacher, explain Newton's three laws of motion in your own words with original examples from daily Indian life. Cover each law thoroughly with its formula and a practical example.`;

// Test current model with current prompt
await testStream('gemini-3.5-flash-lite', originalPrompt, 'Current model, original prompt');
// Test current model with rephrased prompt
await testStream('gemini-3.5-flash-lite', rephrased, 'Current model, rephrased prompt');
// Test gemini-2.0-flash
await testStream('gemini-2.0-flash', rephrased, 'gemini-2.0-flash, rephrased prompt');
// Test gemini-1.5-flash (most stable free tier)
await testStream('gemini-1.5-flash', rephrased, 'gemini-1.5-flash, rephrased prompt');

console.log('\nDiagnosis complete.');
