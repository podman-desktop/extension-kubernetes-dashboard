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

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';
import { expect as playExpect, type NavigationBar, test } from '@podman-desktop/tests-playwright';

import { KubernetesResources } from './model/core/types';
import { KubernetesBar } from './model/pages/navigation';
import { handleWebview } from './utils/webviewHandler';

const KUBECTL_TIMEOUT_MS = process.platform === 'win32' ? 30_000 : 10_000;
const kubeconfig = fileURLToPath(new URL('../../resources/envtest-kubeconfig', import.meta.url));

function kubectl(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line sonarjs/os-command
    execFile(
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      'kubectl',
      ['--kubeconfig', kubeconfig, '--context', 'envtest', '--namespace', 'default', ...args],
      { encoding: 'utf8', timeout: KUBECTL_TIMEOUT_MS },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function expectNotification(navigationBar: NavigationBar, title: string, body: string): Promise<void> {
  const dashboard = await navigationBar.openDashboard();
  await playExpect(dashboard.notificationsBox.getByText(title, { exact: true })).toBeVisible({ timeout: 15_000 });
  await playExpect(dashboard.notificationsBox.getByText(body)).toBeVisible();
}

export function uiStatusErrorsTests(): void {
  test.describe('v1 Status errors in the UI', () => {
    test.setTimeout(120_000);

    let name: string;

    test.beforeEach(async () => {
      name = `dashboard-status-error-${randomUUID().slice(0, 8)}`;
      await kubectl(['create', 'configmap', name, '--from-literal=value=original']);
    });

    test.afterEach(async () => {
      await kubectl(['delete', 'configmap', name, '--ignore-not-found', '--wait=false']);
    });

    async function openConfigMaps(
      runner: Parameters<typeof handleWebview>[0],
      page: Page,
      navigationBar: NavigationBar,
    ): Promise<[Page, Awaited<ReturnType<KubernetesBar['openTabPage']>>]> {
      const [, webview] = await handleWebview(runner, page, navigationBar);
      const navigation = new KubernetesBar(webview);
      // Wait for the navigation to render, or openTabPage can collapse a section which is already expanded.
      await playExpect(navigation.title).toBeVisible();
      const configMapsPage = await navigation.openTabPage(KubernetesResources.ConfigMapsSecrets);
      await playExpect(configMapsPage.heading).toBeVisible();
      return [webview, configMapsPage];
    }

    test('notifies when deleting a resource which no longer exists', async ({ runner, page, navigationBar }) => {
      const [, configMapsPage] = await openConfigMaps(runner, page, navigationBar);
      const row = await configMapsPage.fetchKubernetesResource(name);
      await row.getByRole('button', { name: 'Delete ConfigMap' }).click();

      const dialog = page.getByRole('dialog').filter({ hasText: name });
      await playExpect(dialog).toBeVisible();
      // Remove the resource while the confirmation is pending, so the dashboard deletes a missing resource.
      await kubectl(['delete', 'configmap', name]);
      await dialog.getByRole('button', { name: 'Yes', exact: true }).click();

      await expectNotification(navigationBar, `deletion of ConfigMap ${name}`, `configmaps "${name}" not found`);
    });

    test('notifies when the API server rejects an applied YAML', async ({ runner, page, navigationBar }) => {
      const [webview, configMapsPage] = await openConfigMaps(runner, page, navigationBar);
      const invalidName = `${name}-invalid`;

      await configMapsPage.applyYamlButton.click();
      await webview.getByRole('button', { name: 'Custom yaml to apply' }).click();
      await webview.locator('.monaco-editor .view-lines').click();
      // Label values cannot contain spaces or exclamation marks. The manifest is inserted as a single line
      // of JSON, which is valid YAML, so that the editor does not re-indent it.
      await webview.keyboard.insertText(
        JSON.stringify({
          apiVersion: 'v1',
          kind: 'ConfigMap',
          metadata: { name: invalidName, namespace: 'default', labels: { e2e: 'not a valid value!' } },
        }),
      );
      // Remove any closing characters added by the editor after the inserted text.
      await webview.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+ArrowDown' : 'Control+Shift+End');
      await webview.keyboard.press('Delete');
      await webview.getByRole('button', { name: 'Apply Custom YAML' }).click();
      // The server error is notified, and no resource is reported as applied.
      await playExpect(webview.getByRole('alert', { name: 'Warning Message Content' })).toHaveText(
        'No resource(s) were applied.',
      );

      await expectNotification(
        navigationBar,
        `create of ConfigMap ${invalidName}`,
        `ConfigMap "${invalidName}" is invalid`,
      );
    });
  });
}
