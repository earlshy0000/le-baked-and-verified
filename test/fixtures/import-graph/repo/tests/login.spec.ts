import { test } from 'not-installed-package';
import { LoginPage } from '@/pages/login';
import type { User } from './types/user';

test('signs in', async ({ page }) => {
  const user: User = { name: 'Haruhi Suzumiya' };
  await new LoginPage(page).signIn(user);
});
