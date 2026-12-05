import type { Page } from '@playwright/test';

/**
 * Opens the Owner or Moderator Panel through Private Access with the isolated test
 * instance's random passwords (provided by scripts/run-e2e.mjs, never written to disk).
 * The server decides the role from the password; the panel testid confirms it.
 */
export async function openPrivatePanel(page: Page, base: string, role: 'owner' | 'moderator'): Promise<boolean> {
  const password = role === 'owner' ? process.env.E2E_OWNER_PASSWORD : process.env.E2E_MODERATOR_PASSWORD;
  if (!password) return false;
  await page.goto(`${base}/admin`);
  await page.getByTestId('private-access-password').fill(password);
  await page.keyboard.press('Enter');
  await page.getByTestId(`${role}-panel`).waitFor();
  return true;
}
