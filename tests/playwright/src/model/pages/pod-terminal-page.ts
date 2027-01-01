/**********************************************************************
 * Copyright (C) 2026 Red Hat, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * SPDX-License-Identifier: Apache-2.0
 ***********************************************************************/

import type { Locator, Page } from '@playwright/test';
import { expect as playExpect, test } from '@podman-desktop/tests-playwright';

import { KubernetesResources } from '/@/model/core/types';

import { KubernetesBar } from './navigation';

export class PodTerminalPage {
  readonly terminalTab: Locator;
  readonly summaryTab: Locator;
  readonly output: Locator;
  readonly rows: Locator;
  readonly input: Locator;
  readonly emptyState: Locator;
  private readonly navigation: KubernetesBar;
  private readonly containerPicker: Locator;

  constructor(webview: Page) {
    this.navigation = new KubernetesBar(webview);
    this.terminalTab = webview.getByRole('link', { name: 'Terminal', exact: true });
    this.summaryTab = webview.getByRole('link', { name: 'Summary', exact: true });
    this.output = webview.locator('.xterm').getByRole('list');
    this.rows = this.output.getByRole('listitem');
    this.input = webview.getByRole('textbox', { name: 'Terminal input', exact: true });
    this.emptyState = webview.getByText('No container running', { exact: true });
    this.containerPicker = webview.getByLabel('Select container', { exact: true });
  }

  async openTerminal(pod: string): Promise<void> {
    await test.step(`Open Terminal for pod ${pod}`, async () => {
      const podsPage = await this.navigation.openTabPage(KubernetesResources.Pods);
      await podsPage.openResourceDetails(pod, KubernetesResources.Pods);
      await this.terminalTab.click();
    });
  }

  containerButton(name: string): Locator {
    return this.containerPicker.getByRole('button', { name, exact: true });
  }

  async selectContainer(current: string, next: string): Promise<void> {
    await test.step(`Switch terminal from ${current} to ${next}`, async () => {
      await this.containerButton(current).click();
      await this.containerButton(next).click();
    });
  }

  async expectEcho(text: string): Promise<void> {
    await test.step(`Type and verify terminal echo for ${JSON.stringify(text)}`, async () => {
      await this.input.pressSequentially(text);
      await playExpect(this.output).toContainText(text);
    });
  }
}
