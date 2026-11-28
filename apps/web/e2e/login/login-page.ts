import { expect, type Locator, type Page } from '@playwright/test';
import { BasePage } from '../base-page';

export interface LoginCredentials {
  readonly email: string;
  readonly password: string;
}

export class LoginPage extends BasePage {
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;
  readonly alertBanner: Locator;

  constructor(page: Page) {
    super(page);
    this.emailInput = page.getByLabel('Email');
    this.passwordInput = page.getByLabel('Password');
    this.submitButton = page.getByRole('button', { name: 'Sign in' });
    this.alertBanner = page.getByRole('alert');
  }

  async open(): Promise<void> {
    await super.goto('/login');
    await expect(this.emailInput).toBeVisible();
  }

  async login(credentials: LoginCredentials): Promise<void> {
    await this.emailInput.fill(credentials.email);
    await this.passwordInput.fill(credentials.password);
    await this.submitButton.click();
  }
}
