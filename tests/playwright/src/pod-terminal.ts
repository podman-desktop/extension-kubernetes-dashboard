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

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';
import { expect as playExpect, test } from '@podman-desktop/tests-playwright';

import { clearExecCalls, getExecCalls, patchPodStatus } from '/@/utility/fake-kubelet';

import { KubernetesResources } from './model/core/types';
import { KubernetesBar } from './model/pages/navigation';
import { handleWebview } from './utils/webviewHandler';

const NAMESPACE = 'default';
const SHELL = 'kubernetes-dashboard.podman-desktop.io/shell';
const DEFAULT_COMMAND = ['/bin/sh', '-c', 'if command -v bash >/dev/null 2>&1; then bash; else sh; fi'];

function createPod(pod: string, containers: string[], annotations?: Record<string, string>): void {
  const manifest = {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name: pod, namespace: NAMESPACE, annotations },
    spec: {
      nodeName: 'node1',
      containers: containers.map(name => ({ name, image: 'httpd' })),
    },
  };
  // eslint-disable-next-line sonarjs/os-command, sonarjs/no-os-command-from-path
  execFileSync('kubectl', ['create', '-f', '-'], { input: JSON.stringify(manifest) });
}

async function expectExec(pod: string, container: string, command: string[]): Promise<void> {
  await playExpect
    .poll(() => getExecCalls(NAMESPACE, pod, container), { message: `Exec calls for ${pod}/${container}` })
    .toEqual([{ namespace: NAMESPACE, pod, container, command, tty: true }]);
}

async function expectEcho(page: Page, output: Locator, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Terminal input', exact: true }).pressSequentially(text);
  await playExpect(output).toContainText(text);
}

export function podTerminalTests(): void {
  let pod: string;
  let webview: Page;
  let navigation: KubernetesBar;
  let terminalTab: Locator;
  let output: Locator;

  test.beforeEach(async ({ runner, page, navigationBar }) => {
    pod = `terminal-${randomUUID().slice(0, 8)}`;
    [, webview] = await handleWebview(runner, page, navigationBar);
    navigation = new KubernetesBar(webview);
    terminalTab = webview.getByRole('link', { name: 'Terminal', exact: true });
    output = webview.locator('.xterm').getByRole('list');
  });

  test.afterEach(() => {
    // Envtest has no real kubelet to finish graceful pod deletion.
    // eslint-disable-next-line sonarjs/os-command, sonarjs/no-os-command-from-path
    execFileSync('kubectl', [
      'delete',
      'pod',
      pod,
      '-n',
      NAMESPACE,
      '--ignore-not-found',
      '--force',
      '--grace-period=0',
    ]);
  });

  async function openTerminal(): Promise<void> {
    const podsPage = await navigation.openTabPage(KubernetesResources.Pods);
    await podsPage.openResourceDetails(pod, KubernetesResources.Pods);
    await terminalTab.click();
  }

  test('echoes input and restores the default terminal session after leaving the tab', async () => {
    createPod(pod, ['main']);
    await patchPodStatus(pod, NAMESPACE, ['main']);
    await clearExecCalls(NAMESPACE, pod, 'main');
    await openTerminal();

    await playExpect(output).toContainText('Connected');
    await expectExec(pod, 'main', DEFAULT_COMMAND);
    await expectEcho(webview, output, 'before leaving');

    await webview.getByRole('link', { name: 'Summary', exact: true }).click();
    await playExpect(output).toHaveCount(0);
    await terminalTab.click();

    await playExpect(output).toContainText('before leaving');
    await expectEcho(webview, output, 'after returning');
    await expectExec(pod, 'main', DEFAULT_COMMAND);
  });

  test('uses pod and container annotations and keeps container output separate', async () => {
    createPod(pod, ['main', 'sidecar'], { [SHELL]: '/bin/ash -l', [`${SHELL}.sidecar`]: 'psql -U "report user" ""' });
    await patchPodStatus(pod, NAMESPACE, ['main', 'sidecar']);
    await clearExecCalls(NAMESPACE, pod, 'main');
    await clearExecCalls(NAMESPACE, pod, 'sidecar');
    await openTerminal();

    const containerPicker = webview.getByLabel('Select container', { exact: true });
    await playExpect(containerPicker.getByRole('button', { name: 'main', exact: true })).toBeVisible();
    await expectExec(pod, 'main', ['/bin/ash', '-l']);
    await expectEcho(webview, output, 'main output');

    await containerPicker.getByRole('button', { name: 'main', exact: true }).click();
    await containerPicker.getByRole('button', { name: 'sidecar', exact: true }).click();
    await expectExec(pod, 'sidecar', ['psql', '-U', 'report user', '']);
    await expectEcho(webview, output, 'sidecar output');
    await playExpect(output).not.toContainText('main output');

    await containerPicker.getByRole('button', { name: 'sidecar', exact: true }).click();
    await containerPicker.getByRole('button', { name: 'main', exact: true }).click();
    await playExpect(output).toContainText('main output');
    await playExpect(output).not.toContainText('sidecar output');
    await expectExec(pod, 'main', ['/bin/ash', '-l']);
  });

  test('uses the default command when a container override is malformed', async () => {
    createPod(pod, ['main'], { [SHELL]: '/bin/ash -l', [`${SHELL}.main`]: 'bash -c "unclosed' });
    await patchPodStatus(pod, NAMESPACE, ['main']);
    await clearExecCalls(NAMESPACE, pod, 'main');
    await openTerminal();

    await playExpect(output).toContainText('Connected');
    await expectExec(pod, 'main', DEFAULT_COMMAND);
  });

  test('keeps the session usable after the webview is resized', async ({ page }) => {
    createPod(pod, ['main']);
    await patchPodStatus(pod, NAMESPACE, ['main']);
    await clearExecCalls(NAMESPACE, pod, 'main');
    await openTerminal();
    await expectEcho(webview, output, 'before resize');

    const frame = page.getByRole('document', { name: 'Webview Kubernetes' });
    const style = await frame.getAttribute('style');
    const rows = output.getByRole('listitem');
    const initialRows = await rows.count();
    try {
      await frame.evaluate(element => {
        const frame = element as HTMLElement;
        frame.style.setProperty('height', `${frame.clientHeight - 100}px`, 'important');
        frame.style.setProperty('flex', 'none', 'important');
      });
      await playExpect.poll(() => rows.count()).toBeLessThan(initialRows);
      await expectEcho(webview, output, 'after resize');
      await expectExec(pod, 'main', DEFAULT_COMMAND);
    } finally {
      await frame.evaluate((element, style) => {
        if (typeof style === 'string') {
          element.setAttribute('style', style);
        } else {
          element.removeAttribute('style');
        }
      }, style);
    }
  });

  test('shows the empty state when no container is running', async () => {
    createPod(pod, ['main']);
    await clearExecCalls(NAMESPACE, pod, 'main');
    await openTerminal();

    await playExpect(webview.getByText('No container running', { exact: true })).toBeVisible();
    await playExpect(webview.getByRole('textbox', { name: 'Terminal input', exact: true })).toHaveCount(0);
    playExpect(await getExecCalls(NAMESPACE, pod, 'main')).toEqual([]);
  });
}
