import { execSync } from 'child_process';
import path from 'path';

export async function setup() {
  const backendDir = path.resolve(__dirname, '..');
  execSync('npx prisma db push --skip-generate', {
    cwd: backendDir,
    env: {
      ...process.env,
      DATABASE_URL: 'file:./test.db',
    },
    stdio: 'pipe',
  });
}
