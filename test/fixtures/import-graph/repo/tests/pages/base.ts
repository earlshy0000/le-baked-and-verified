import { cycleA } from './cycle-a';

export class BasePage {
  constructor(readonly page?: unknown) {
    cycleA();
  }
}
