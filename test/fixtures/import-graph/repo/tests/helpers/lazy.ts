import { readFileSync } from 'node:fs';
import { join } from 'path';

export const read = () => readFileSync(join('a', 'b'), 'utf8');
