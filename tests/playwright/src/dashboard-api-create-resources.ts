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
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { KubernetesObject } from '@podman-desktop/kubernetes-dashboard-extension-api';
import { expect as playExpect, PreferencesPage, test } from '@podman-desktop/tests-playwright';

import { DashboardApiClient } from './utility/dashboard-api-client';
import { expectKubernetesContext } from './utility/kubernetes';

const ADMIN = 'envtest';
const DESTINATION = 'create-target';
const RESTRICTED = 'create-denied';
const GATED = 'create-gated';
const NAMESPACE = `dashboard-api-create-${randomUUID()}`;
const ROUTE_VERSION = 'route.openshift.io/v1';
const KUBECONFIG = fileURLToPath(new URL('../../resources/envtest-kubeconfig', import.meta.url));
const USER_KUBECONFIG = fileURLToPath(new URL('../../resources/envtest-kubeconfig-user1', import.meta.url));
const DASHBOARD_KUBECONFIG = fileURLToPath(new URL('../tests/playwright/resources/kube-config', import.meta.url));
const KUBECTL_TIMEOUT_MS = process.platform === 'win32' ? 30_000 : 10_000;

interface KubeconfigFile {
  apiVersion: string;
  kind: string;
  'current-context': string;
  contexts: { name: string; context: { cluster: string; user: string; namespace?: string } }[];
  clusters: { name: string; cluster: { server: string; 'insecure-skip-tls-verify'?: boolean } }[];
  users: { name: string; user: object }[];
}

function kubectl(args: string[], input?: object, config = KUBECONFIG): Promise<string> {
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line sonarjs/os-command
    const child = execFile(
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      'kubectl',
      ['--kubeconfig', config, ...args],
      { encoding: 'utf8', timeout: KUBECTL_TIMEOUT_MS },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin?.on('error', reject);
    child.stdin?.end(input === undefined ? undefined : JSON.stringify(input));
  });
}

async function readConfig(file: string): Promise<KubeconfigFile> {
  return JSON.parse(
    await kubectl(['config', 'view', '--raw', '--flatten', '-o', 'json'], undefined, file),
  ) as KubeconfigFile;
}

function manifests(...resources: KubernetesObject[]): string {
  // JSON is valid YAML and lets the fixtures share their objects with kubectl.
  return resources.map(resource => JSON.stringify(resource)).join('\n---\n');
}

function pod(name: string): KubernetesObject {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name, namespace: 'default' },
    spec: {
      serviceAccountName: NAMESPACE,
      automountServiceAccountToken: false,
      containers: [{ name: 'main', image: 'registry.k8s.io/pause:3.10' }],
    },
  };
}

function service(name: string, port = 80): KubernetesObject {
  return { apiVersion: 'v1', kind: 'Service', metadata: { name }, spec: { ports: [{ port }] } };
}

function route(name: string): KubernetesObject {
  return { apiVersion: ROUTE_VERSION, kind: 'Route', metadata: { name }, spec: { to: { kind: 'Service', name } } };
}

export function dashboardApiCreateResourcesTests(): void {
  test.describe('createResources and destination APIs', () => {
    test.setTimeout(90_000);
    let client: DashboardApiClient;
    let config: KubeconfigFile;
    let name: string;

    test.beforeAll(async ({ navigationBar, page }) => {
      const admin = await readConfig(KUBECONFIG);
      const restricted = await readConfig(USER_KUBECONFIG);
      const source = admin.contexts.find(context => context.name === admin['current-context'])!;
      const limited = restricted.contexts.find(context => context.name === restricted['current-context'])!;
      const limitedCluster = restricted.clusters.find(cluster => cluster.name === limited.context.cluster)!;
      const limitedUser = restricted.users.find(user => user.name === limited.context.user)!;
      config = {
        ...admin,
        clusters: [...admin.clusters, { ...limitedCluster, name: RESTRICTED }],
        users: [...admin.users, { ...limitedUser, name: RESTRICTED }],
        contexts: [
          ...admin.contexts,
          { name: DESTINATION, context: { ...source.context, namespace: 'default' } },
          { name: RESTRICTED, context: { cluster: RESTRICTED, user: RESTRICTED, namespace: NAMESPACE } },
        ],
      };

      await kubectl(['create', '-f', '-'], { apiVersion: 'v1', kind: 'Namespace', metadata: { name: NAMESPACE } });
      for (const namespace of [NAMESPACE, 'default']) {
        await kubectl(['create', 'serviceaccount', NAMESPACE, '-n', namespace]);
      }
      await kubectl(['apply', '-f', '-'], {
        apiVersion: 'apiextensions.k8s.io/v1',
        kind: 'CustomResourceDefinition',
        metadata: { name: 'routes.route.openshift.io' },
        spec: {
          group: 'route.openshift.io',
          scope: 'Namespaced',
          names: { plural: 'routes', singular: 'route', kind: 'Route' },
          versions: [
            {
              name: 'v1',
              served: true,
              storage: true,
              schema: { openAPIV3Schema: { type: 'object', 'x-kubernetes-preserve-unknown-fields': true } },
            },
          ],
        },
      });
      await kubectl(['wait', '--for=condition=Established', 'crd/routes.route.openshift.io', '--timeout=15s']);
      await mkdir(dirname(DASHBOARD_KUBECONFIG), { recursive: true });
      await selectTestContext(ADMIN);
      const settings = await navigationBar.openSettings();
      await settings.expandPreferencesTab();
      const preferences = await settings.openTabPage(PreferencesPage);
      await preferences.selectKubeFile(DASHBOARD_KUBECONFIG);
      await expectKubernetesContext(page, ADMIN);
      client = await DashboardApiClient.create();
      await playExpect.poll(async () => (await client.getApiResources('v1')).groupVersion).toBe('v1');
    });

    test.beforeEach(() => {
      name = `dashboard-create-${randomUUID()}`;
    });

    test.afterEach(async () => {
      await selectTestContext(ADMIN);
      for (const namespace of [NAMESPACE, 'default']) {
        const resources = ['pod', 'service', 'route'].map(kind => `${kind}/${name}`);
        await kubectl(['delete', ...resources, '-n', namespace, '--ignore-not-found', '--wait=false']);
      }
      await kubectl(['delete', 'clusterrole', name, '--ignore-not-found', '--wait=false']);
    });

    test.afterAll(async ({ page }) => {
      await copyFile(KUBECONFIG, DASHBOARD_KUBECONFIG);
      await kubectl(['delete', 'serviceaccount', NAMESPACE, '-n', 'default', '--ignore-not-found', '--wait=false']);
      await kubectl(['delete', 'crd', 'routes.route.openshift.io', '--ignore-not-found', '--timeout=15s']);
      await kubectl(['delete', 'namespace', NAMESPACE, '--ignore-not-found', '--wait=false']);
      await expectKubernetesContext(page, ADMIN);
    });

    async function selectTestContext(contextName: string, value = config): Promise<void> {
      await writeFile(DASHBOARD_KUBECONFIG, JSON.stringify({ ...value, 'current-context': contextName }));
    }

    test('creates ordered manifests in the explicit context and namespace, including a custom resource', async ({
      page,
    }) => {
      await selectTestContext(RESTRICTED);
      await expectKubernetesContext(page, RESTRICTED);
      await playExpect
        .poll(async () => {
          const result = await client.nextContextsHealth(3_000);
          return result.healths.some(health => health.contextName === RESTRICTED && !health.checking);
        })
        .toBe(true);

      const created = await client.createResources(
        DESTINATION,
        NAMESPACE,
        manifests(pod(name), service(name), route(name)),
      );
      playExpect(created.map(resource => resource.kind)).toEqual(['Pod', 'Service', 'Route']);
      for (const result of created) {
        playExpect(result).toMatchObject({
          contextName: DESTINATION,
          name,
          namespace: NAMESPACE,
          uid: playExpect.any(String),
        });
        const uid = await kubectl(['get', result.kind, name, '-n', NAMESPACE, '-o', 'jsonpath={.metadata.uid}']);
        playExpect(uid).toBe(result.uid);
      }
      playExpect(await kubectl(['get', 'pod', name, '-n', 'default', '--ignore-not-found', '-o', 'name'])).toBe('');
      const routeService = await kubectl(['get', 'route', name, '-n', NAMESPACE, '-o', 'jsonpath={.spec.to.name}']);
      playExpect(routeService).toBe(name);
    });

    test('creates a cluster-scoped kind without a namespace', async () => {
      const document = {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRole',
        metadata: { name },
        rules: [],
      };
      const [result] = await client.createResources(DESTINATION, undefined, manifests(document));
      playExpect(result).toMatchObject({ name, kind: 'ClusterRole', uid: playExpect.any(String) });
      playExpect(result?.namespace).toBeUndefined();
      const uid = await kubectl(['get', 'clusterrole', name, '-o', 'jsonpath={.metadata.uid}']);
      playExpect(result?.uid).toBe(uid);
    });

    test('returns the conflict and kept resources, leaves the existing Service intact and skips later documents', async ({
      page,
    }) => {
      await kubectl(['create', '-n', NAMESPACE, '-f', '-'], service(name, 81));
      await playExpect(
        client.createResources(DESTINATION, NAMESPACE, manifests(pod(name), service(name), route(name))),
      ).rejects.toMatchObject({
        name: 'CreateResourcesError',
        statusCode: 409,
        contextName: DESTINATION,
        failedResource: { kind: 'Service', name, namespace: NAMESPACE },
        createdResources: [{ kind: 'Pod', name, namespace: NAMESPACE, uid: playExpect.any(String) }],
      });

      playExpect((await kubectl(['get', 'pod', name, '-n', NAMESPACE, '-o', 'name'])).trim()).toBe(`pod/${name}`);
      playExpect(await kubectl(['get', 'service', name, '-n', NAMESPACE, '-o', 'jsonpath={.spec.ports[0].port}'])).toBe(
        '81',
      );
      playExpect(await kubectl(['get', 'route', name, '-n', NAMESPACE, '--ignore-not-found', '-o', 'name'])).toBe('');
      await playExpect(page.getByText(`create of Service ${name}`, { exact: true })).toHaveCount(0);
    });

    test('returns a permission error and creates nothing in a different context as a fallback', async () => {
      await playExpect(
        client.createResources(RESTRICTED, NAMESPACE, manifests(pod(name), service(name))),
      ).rejects.toMatchObject({
        name: 'CreateResourcesError',
        statusCode: 403,
        failedResource: { kind: 'Pod', name, namespace: NAMESPACE },
        createdResources: [],
      });
      for (const kind of ['pod', 'service']) {
        playExpect(await kubectl(['get', kind, name, '-n', NAMESPACE, '--ignore-not-found', '-o', 'name'])).toBe('');
      }
    });

    test('keeps the resolved destination when the current context changes during creation', async ({ page }) => {
      const posts: string[] = [];
      let finishFirst: (() => void) | undefined;
      const server = createServer((request, response) => {
        response.setHeader('Content-Type', 'application/json');
        if (request.method === 'GET' && request.url === '/readyz') {
          // The fixture serves discovery and creation without starting Dashboard watches.
          response.writeHead(503).end('{}');
        } else if (request.method === 'GET' && request.url === '/apis') {
          response.end(JSON.stringify({ apiVersion: 'v1', kind: 'APIGroupList', groups: [] }));
        } else if (request.method === 'GET' && request.url === '/api/v1') {
          response.end(
            JSON.stringify({
              apiVersion: 'v1',
              kind: 'APIResourceList',
              groupVersion: 'v1',
              resources: [
                { name: 'pods', kind: 'Pod', namespaced: true, verbs: ['create'] },
                { name: 'services', kind: 'Service', namespaced: true, verbs: ['create'] },
              ],
            }),
          );
        } else if (request.method === 'POST' && request.url?.startsWith(`/api/v1/namespaces/${NAMESPACE}/`)) {
          const path = request.url;
          posts.push(path);
          request.resume();
          const finish = (): void => {
            if (response.writableEnded) {
              return;
            }
            response.statusCode = 201;
            response.end(
              JSON.stringify({
                apiVersion: 'v1',
                kind: path.endsWith('/pods') ? 'Pod' : 'Service',
                metadata: { name, namespace: NAMESPACE, uid: randomUUID() },
              }),
            );
          };
          if (posts.length === 1) {
            finishFirst = finish;
          } else {
            finish();
          }
        } else {
          response.writeHead(404).end('{}');
        }
      });
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      try {
        const address = server.address();
        if (!address || typeof address === 'string') {
          throw new Error('Expected a loopback Kubernetes fixture address');
        }
        const withGate: KubeconfigFile = {
          ...config,
          clusters: [
            ...config.clusters,
            {
              name: GATED,
              cluster: {
                server: `http://127.0.0.1:${address.port}`,
                'insecure-skip-tls-verify': true,
              },
            },
          ],
          users: [...config.users, { name: GATED, user: {} }],
          contexts: [...config.contexts, { name: GATED, context: { cluster: GATED, user: GATED } }],
        };
        await selectTestContext(GATED, withGate);
        await expectKubernetesContext(page, GATED);
        await playExpect.poll(() => client.getApiVersions()).toEqual({ groups: [] });
        const creating = client.createResources(GATED, NAMESPACE, manifests(pod(name), service(name)));
        // Keep a failed bridge request observable while waiting for the first Kubernetes POST.
        void creating.catch(() => undefined);
        await playExpect.poll(() => posts).toEqual([`/api/v1/namespaces/${NAMESPACE}/pods`]);
        await selectTestContext(ADMIN, withGate);
        await expectKubernetesContext(page, ADMIN);
        await playExpect
          .poll(async () => (await client.getApiVersions()).groups.some(group => group.name === 'route.openshift.io'))
          .toBe(true);
        finishFirst?.();
        const result = await creating;
        playExpect(result.map(resource => resource.contextName)).toEqual([GATED, GATED]);
        playExpect(posts).toEqual([`/api/v1/namespaces/${NAMESPACE}/pods`, `/api/v1/namespaces/${NAMESPACE}/services`]);
      } finally {
        finishFirst?.();
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    });
  });
}
