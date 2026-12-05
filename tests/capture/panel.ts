import type { Page } from '@playwright/test';

/** Opens the owner or moderator panel with the test instance's credentials (before: one admin). */
export async function openPrivatePanel(page: Page, base: string, role: 'owner' | 'moderator'): Promise<boolean> {
  if (role === 'moderator') return false; // The original build has a single admin role.
  await page.goto(`${base}/admin`);
  await page.getByLabel('Username').fill(process.env.E2E_ADMIN_USER ?? '');
  await page.getByLabel('Password').fill(process.env.E2E_ADMIN_PASSWORD ?? '');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByTestId('admin-dashboard').waitFor();
  return true;
}
