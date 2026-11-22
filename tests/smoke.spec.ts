import { expect, test } from '@playwright/test';

test('clicking a button updates the page', async ({ page }) => {
  await page.setContent(`
    <button>Start</button>
    <p role="status">Ready</p>
    <script>
      document.querySelector('button').addEventListener('click', () => {
        document.querySelector('[role="status"]').textContent = 'Started';
      });
    </script>
  `);

  await page.getByRole('button', { name: 'Start' }).click();
  await expect(page.getByRole('status')).toHaveText('Started');
});
