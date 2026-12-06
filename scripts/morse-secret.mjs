/**
 * Секреты радио: открытый текст, который передаёт морзянка.
 *
 * В клиенте этого текста нет — там он лежит числами в `src/lib/morse.ts`.
 * Открытый вид хранится в `workers/secrets.ts` (файл уезжает только в воркер),
 * чтобы информацию нельзя было потерять при правках.
 *
 *   node scripts/morse-secret.mjs             — показать текст и сверить с числами
 *   node scripts/morse-secret.mjs "новый текст" — напечатать новый массив чисел
 *
 * Меняешь текст — правь `workers/secrets.ts` и вставляй напечатанные числа в
 * `src/lib/morse.ts` вместо RADIO_TEXT_WORDS.
 */
import { readFileSync } from 'node:fs';

const KEY = 0x7a31;
const STEP = 7919;

const encode = (text) => {
  const words = [];
  for (let index = 0; index < text.length; index += 1) {
    words.push(text.charCodeAt(index) ^ ((KEY + index * STEP) & 0xffff));
  }
  return words;
};

const decode = (words) => {
  let text = '';
  for (let index = 0; index < words.length; index += 1) {
    text += String.fromCharCode(words[index] ^ ((KEY + index * STEP) & 0xffff));
  }
  return text;
};

const printWords = (words) => {
  for (let index = 0; index < words.length; index += 12) {
    console.log(`  ${words.slice(index, index + 12).join(', ')},`);
  }
};

const argument = process.argv.slice(2).join(' ').trim();
if (argument) {
  console.log('// RADIO_TEXT_WORDS');
  printWords(encode(argument));
  process.exit(0);
}

const secrets = readFileSync('workers/secrets.ts', 'utf8');
const plain = secrets.match(/GAME_RADIO_TEXT\s*=\s*'([^']*)'/)?.[1] ?? '';
const morse = readFileSync('src/lib/morse.ts', 'utf8');
const block = morse.match(/RADIO_TEXT_WORDS: number\[\]\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? '';
const words = block
  .split(',')
  .map((part) => part.trim())
  .filter((part) => part.length > 0)
  .map((part) => Number(part))
  .filter((value) => Number.isInteger(value));

const decoded = decode(words);
console.log('текст в workers/secrets.ts:');
console.log(`  ${plain}`);
console.log('текст из чисел в src/lib/morse.ts:');
console.log(`  ${decoded}`);
console.log(plain === decoded ? 'совпадают — всё на месте' : 'РАСХОЖДЕНИЕ: числа надо пересобрать');
process.exit(plain === decoded ? 0 : 1);
