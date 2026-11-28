import { expect, type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base-page';

export class LoginPage extends BasePage {
  readonly emailInput: Locator;
  readonly sendCodeButton: Locator;
  readonly codeInput: Locator;
  readonly verifyButton: Locator;
  readonly changeEmailButton: Locator;
  readonly statusNotice: Locator;
  readonly alertBanner: Locator;

  constructor(page: Page) {
    super(page);
    this.emailInput = page.getByLabel('Email');
    this.sendCodeButton = page.getByRole('button', { name: 'Send code' });
    this.codeInput = page.getByLabel('6-digit code');
    this.verifyButton = page.getByRole('button', { name: 'Verify and sign in' });
    this.changeEmailButton = page.getByRole('button', { name: 'Change email' });
    this.statusNotice = page.getByRole('status');
    this.alertBanner = page.getByRole('alert');
  }

  async open(): Promise<void> {
    await super.goto('/login');
    await expect(this.emailInput).toBeVisible();
  }

  async requestCode(email: string): Promise<void> {
    await this.emailInput.fill(email);
    await this.sendCodeButton.click();
    await expect(this.codeInput).toBeVisible();
  }

  async submitCode(code: string): Promise<void> {
    await this.codeInput.fill(code);
    await this.verifyButton.click();
  }
}
