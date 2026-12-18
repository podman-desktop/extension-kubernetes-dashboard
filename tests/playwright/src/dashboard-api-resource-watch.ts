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

import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { expect as playExpect, PreferencesPage, test } from '@podman-desktop/tests-playwright';

import { DashboardApiClient } from './utility/dashboard-api-client';
import { expectKubernetesContext } from './utility/kubernetes';

const CRD_RESOURCE_NAME = 'customresourcedefinitions.apiextensions.k8s.io';

interface SingleContextConfig {
  clusters: { cluster: object }[];
  users: { user: object }[];
}

export function dashboardApiResourceWatchTests(
  envtestKubeconfig: string,
  contextName: string,
  kubectl: (args: string[], input?: string, configPath?: string) => Promise<string>,
): void {
  async function contextEntries(
    file: string,
    name: string,
  ): Promise<{
    cluster: { name: string; cluster: object };
    user: { name: string; user: object };
    context: { name: string; context: { cluster: string; user: string } };
  }> {
    const json = await kubectl(['config', 'view', '--raw', '--minify', '--flatten', '-o', 'json'], undefined, file);
    const config: SingleContextConfig = JSON.parse(json);
    return {
      cluster: { name, cluster: config.clusters[0].cluster },
      user: { name, user: config.users[0].user },
      context: { name, context: { cluster: name, user: name } },
    };
  }

  async function installWidget(file: string, group: string, version: string, name: string): Promise<void> {
    const definition = {
      apiVersion: 'apiextensions.k8s.io/v1',
      kind: 'CustomResourceDefinition',
      metadata: { name: `widgets.${group}` },
      spec: {
        group,
        scope: 'Namespaced',
        names: { kind: 'Widget', plural: 'widgets', singular: 'widget' },
        versions: [{ name: version, served: true, storage: true, schema: { openAPIV3Schema: { type: 'object' } } }],
      },
    };
    await kubectl(['create', '-f', '-'], JSON.stringify(definition), file);
    await kubectl(['wait', '--for=condition=Established', `crd/widgets.${group}`], undefined, file);
    await kubectl(
      ['create', '-f', '-'],
      JSON.stringify({
        apiVersion: `${group}/${version}`,
        kind: 'Widget',
        metadata: { name, labels: { state: 'initial' } },
      }),
      file,
    );
  }

  test('reports resource-not-found and discovers the resource after watching its CRD', async () => {
    test.setTimeout(120_000);
    const client = await DashboardApiClient.create();
    const group = `watch-${randomUUID()}.example.com`;
    const resourceName = `widgets.${group}`;
    const options = { contextName, resourceName };
    const widgetName = 'installed-widget';

    try {
      await test.step('Receive the missing-resource status and unsubscribe', async () => {
        for await (const update of client.watchResources(options, 20_000)) {
          const missing = update.resources.find(resource => resource.status === 'resource-not-found');
          if (!missing) continue;

          playExpect(missing).toEqual({ ...options, items: [], status: 'resource-not-found' });
          return;
        }
        throw new Error('Resource subscription closed before reporting resource-not-found');
      });

      await test.step('Subscribe to CRDs and observe the new definition become established', async () => {
        const updates = client.watchResources({ contextName, resourceName: CRD_RESOURCE_NAME });
        try {
          const initial = await updates.next();
          playExpect(initial.done).toBe(false);
          await installWidget(envtestKubeconfig, group, 'v1', widgetName);

          for await (const update of updates) {
            const definitions = update.resources.find(
              resource => resource.contextName === contextName && resource.resourceName === CRD_RESOURCE_NAME,
            );
            const crd = definitions?.items.find(item => item.metadata?.name === resourceName);
            const status = crd?.status as { conditions?: { type: string; status: string }[] } | undefined;
            if (
              status?.conditions?.some(condition => condition.type === 'Established' && condition.status === 'True')
            ) {
              return;
            }
          }
          throw new Error('CRD subscription closed before reporting the established definition');
        } finally {
          await updates.return(undefined);
        }
      });

      await test.step('Subscribe to the resource again and receive the installed object', async () => {
        for await (const update of client.watchResources(options, 20_000)) {
          const resource = update.resources.find(
            entry => entry.contextName === contextName && entry.resourceName === resourceName,
          );
          playExpect(resource?.status).toBeUndefined();
          if (!resource?.items.length) continue;

          playExpect(resource.items.map(item => item.metadata?.name)).toEqual([widgetName]);
          return;
        }
        throw new Error('Resource subscription closed before reporting the installed object');
      });
    } finally {
      await kubectl(['delete', 'crd', resourceName, '--ignore-not-found', '--wait=false']);
    }
  });

  test('watches a discovered resource in the explicitly selected context', async ({ page, navigationBar }) => {
    test.setTimeout(120_000);
    const client = await DashboardApiClient.create();
    const preferences = await navigationBar.openSettings();
    await preferences.expandPreferencesTab();
    const preferencesPage = await preferences.openTabPage(PreferencesPage);
    const previousKubeconfig = await preferencesPage.kubePathInput.inputValue();

    const directory = await mkdtemp(join(tmpdir(), 'dashboard-watch-'));
    const second = join(directory, 'second');
    const combined = join(directory, 'combined');
    const group = `watch-${randomUUID()}.example.com`;
    const resourceName = `widgets.${group}`;
    // A separate API server serves a different version of the same CRD.
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    const cluster = spawn('envtest-start', [second], { stdio: 'inherit' });
    const exited = new Promise<void>((resolve, reject) => {
      cluster.once('error', reject);
      cluster.once('exit', () => resolve());
    });
    try {
      await Promise.race([
        playExpect
          .poll(
            () =>
              access(second).then(
                () => true,
                () => false,
              ),
            { timeout: 30_000 },
          )
          .toBe(true),
        exited.then(() => {
          throw new Error('Second envtest cluster exited during startup');
        }),
      ]);
      const current = await contextEntries(envtestKubeconfig, 'watch-current');
      const selected = await contextEntries(second, 'watch-selected');
      await writeFile(
        combined,
        JSON.stringify({
          apiVersion: 'v1',
          kind: 'Config',
          'current-context': current.context.name,
          contexts: [current.context, selected.context],
          clusters: [current.cluster, selected.cluster],
          users: [current.user, selected.user],
        }),
        { mode: 0o600 },
      );

      await installWidget(envtestKubeconfig, group, 'v1', 'current-only');
      await installWidget(second, group, 'v2', 'selected-only');
      await preferencesPage.selectKubeFile(combined);
      await expectKubernetesContext(page, current.context.name);
      await client.connect(selected.context.name, { resources: [resourceName] });

      let edited = false;
      for await (const update of client.watchResources({ contextName: selected.context.name, resourceName })) {
        const entry = update.resources.find(
          r => r.contextName === selected.context.name && r.resourceName === resourceName,
        );
        if (!entry?.items.length) continue;
        playExpect(entry.items.map(item => item.metadata?.name)).toEqual(['selected-only']);
        const labels = entry.items[0].metadata?.labels;
        if (edited && (labels as { state: string }).state === 'edited') return;
        playExpect(labels).toEqual({ state: 'initial' });
        if (!edited) {
          await kubectl(['label', resourceName, 'selected-only', 'state=edited', '--overwrite'], undefined, second);
          edited = true;
        }
      }
      throw new Error('Resource subscription closed before the edited object arrived');
    } finally {
      try {
        await preferencesPage.kubePathInput.fill(previousKubeconfig);
        await playExpect
          .poll(() => preferencesPage.getStoredPreferenceValue('kubernetes.Kubeconfig'))
          .toBe(previousKubeconfig);
        await kubectl(['delete', 'crd', resourceName, '--ignore-not-found', '--wait=false']);
      } finally {
        if (cluster.pid && typeof cluster.exitCode !== 'number' && !cluster.signalCode) {
          if (process.platform === 'win32') {
            // Stop the API server and etcd as well as their parent on Windows.
            // eslint-disable-next-line sonarjs/no-os-command-from-path
            await promisify(execFile)('taskkill', ['/pid', String(cluster.pid), '/t', '/f']);
          } else {
            cluster.kill('SIGTERM');
          }
          await exited;
        }
        await rm(directory, { recursive: true, force: true });
      }
    }
  });
}
