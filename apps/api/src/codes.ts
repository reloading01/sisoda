import { randomInt } from 'node:crypto';

// No 0/o, 1/l/i so codes survive being read aloud or retyped.
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export const generateCode = (length: number) =>
  Array.from({ length }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
