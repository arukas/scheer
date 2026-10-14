import dotenv from 'dotenv';
import { join } from 'node:path';

export function loadBuildEnv(root = process.cwd()): void {
  dotenv.config({ path: [join(root, '.env.local'), join(root, '.env')], quiet: true });
}
