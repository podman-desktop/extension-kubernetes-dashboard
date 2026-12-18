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

import { expect as playExpect, test } from '@podman-desktop/tests-playwright';

import { getExecCalls, patchPodStatus } from '/@/utility/fake-kubelet';

import { PodTerminalPage } from './model/pages/pod-terminal-page';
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
    .toMatchObject([{ namespace: NAMESPACE, pod, container, command, tty: true }]);
}

export function podTerminalTests(): void {
  let pod: string;
  let terminal: PodTerminalPage;

  test.beforeEach(async ({ runner, page, navigationBar }) => {
    pod = `terminal-${randomUUID().slice(0, 8)}`;
    const [, webview] = await handleWebview(runner, page, navigationBar);
    terminal = new PodTerminalPage(webview);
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

  test('echoes input and restores the default terminal session after leaving the tab', async () => {
    createPod(pod, ['main']);
    await patchPodStatus(pod, NAMESPACE, ['main']);
    await terminal.openTerminal(pod);

    await playExpect(terminal.output).toContainText('Connected');
    await expectExec(pod, 'main', DEFAULT_COMMAND);
    await terminal.expectEcho('before leaving');

    await terminal.summaryTab.click();
    await playExpect(terminal.output).toHaveCount(0);
    await terminal.terminalTab.click();

    await playExpect(terminal.output).toContainText('before leaving');
    await terminal.expectEcho('after returning');
    await expectExec(pod, 'main', DEFAULT_COMMAND);
  });

  test('uses pod and container annotations and keeps container output separate', async () => {
    createPod(pod, ['main', 'sidecar'], { [SHELL]: '/bin/ash -l', [`${SHELL}.sidecar`]: 'psql -U "report user" ""' });
    await patchPodStatus(pod, NAMESPACE, ['main', 'sidecar']);
    await terminal.openTerminal(pod);

    await playExpect(terminal.containerButton('main')).toBeVisible();
    await expectExec(pod, 'main', ['/bin/ash', '-l']);
    await terminal.expectEcho('main output');

    await terminal.selectContainer('main', 'sidecar');
    await expectExec(pod, 'sidecar', ['psql', '-U', 'report user', '']);
    await terminal.expectEcho('sidecar output');
    await playExpect(terminal.output).not.toContainText('main output');

    await terminal.selectContainer('sidecar', 'main');
    await playExpect(terminal.output).toContainText('main output');
    await playExpect(terminal.output).not.toContainText('sidecar output');
    await expectExec(pod, 'main', ['/bin/ash', '-l']);
  });

  test('uses the default command when a container override is malformed', async () => {
    createPod(pod, ['main'], { [SHELL]: '/bin/ash -l', [`${SHELL}.main`]: 'bash -c "unclosed' });
    await patchPodStatus(pod, NAMESPACE, ['main']);
    await terminal.openTerminal(pod);

    await playExpect(terminal.output).toContainText('Connected');
    await expectExec(pod, 'main', DEFAULT_COMMAND);
  });

  test('forwards the new terminal size and keeps the session usable after resize', async ({ page }) => {
    createPod(pod, ['main']);
    await patchPodStatus(pod, NAMESPACE, ['main']);
    await terminal.openTerminal(pod);
    await terminal.expectEcho('before resize');

    const frame = page.getByRole('document', { name: 'Webview Kubernetes' });
    const style = await frame.getAttribute('style');
    const initialRows = await terminal.rows.count();
    const getReportedRows = async (): Promise<number | undefined> => {
      const [call] = await getExecCalls(NAMESPACE, pod, 'main');
      return call?.terminalSize?.height;
    };
    await playExpect.poll(getReportedRows, { message: 'Rows reported by the kubelet before resize' }).toBe(initialRows);

    try {
      await frame.evaluate(element => {
        const frame = element as HTMLElement;
        frame.style.setProperty('height', `${frame.clientHeight - 100}px`, 'important');
        frame.style.setProperty('flex', 'none', 'important');
      });
      await playExpect.poll(() => terminal.rows.count()).toBeLessThan(initialRows);
      const resizedRows = await terminal.rows.count();
      await playExpect
        .poll(getReportedRows, { message: 'Rows reported by the kubelet after resize' })
        .toBe(resizedRows);
      await terminal.expectEcho('after resize');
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
    await terminal.openTerminal(pod);

    await playExpect(terminal.emptyState).toBeVisible();
    await playExpect(terminal.input).toHaveCount(0);
    playExpect(await getExecCalls(NAMESPACE, pod, 'main')).toEqual([]);
  });
}
