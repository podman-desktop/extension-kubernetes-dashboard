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

import type { KubernetesObject, V1APIResource } from '@kubernetes/client-node';
import { ApiException, KubeConfig } from '@kubernetes/client-node';
import { window } from '@podman-desktop/api';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import { ContextsManager } from './contexts-manager.js';
import { KubernetesApiValidator } from './kubernetes-api-validator.js';

vi.mock(import('@kubernetes/client-node'));

class TestContextsManager extends ContextsManager {
  constructor() {
    super();
    this.kubernetesApiValidator = new KubernetesApiValidator();
  }
}

const context = { name: 'context1', cluster: 'cluster1', user: 'user1', namespace: 'ns1' };
const configMapResource = { name: 'configmaps', namespaced: true };
const configMapManifest = 'apiVersion: v1\nkind: ConfigMap\nmetadata: {name: config}';

const client: {
  findResource(apiVersion: string, kind: string): Promise<Pick<V1APIResource, 'name' | 'namespaced'>>;
  collectionPath(apiVersion: string, plural: string, namespace?: string): string;
  createDocument(path: string, body: KubernetesObject): Promise<KubernetesObject>;
} = {
  findResource: vi.fn(),
  collectionPath: vi.fn(),
  createDocument: vi.fn(),
};

let manager: TestContextsManager;

beforeEach(async () => {
  vi.resetAllMocks();

  const kubeConfig = new KubeConfig();
  kubeConfig.clusters = [];
  kubeConfig.users = [];
  kubeConfig.currentContext = '';
  vi.mocked(kubeConfig.getContexts).mockReturnValue([context]);
  vi.mocked(KubeConfig.prototype.makeApiClient).mockReturnValue(client);

  manager = new TestContextsManager();
  await manager.update(kubeConfig);
});

describe('createResources', () => {
  test('returns the creation failure without notifying the Dashboard', async () => {
    const path = '/api/v1/namespaces/ns1/configmaps';
    const error = Object.assign(new ApiException(409, 'AlreadyExists', {}, {}), {
      code: 409,
      message: 'AlreadyExists',
      headers: {},
    });
    vi.mocked(client.findResource).mockResolvedValue(configMapResource);
    vi.mocked(client.collectionPath).mockReturnValue(path);
    vi.mocked(client.createDocument).mockRejectedValue(error);

    await expect(manager.createResources(context.name, 'ns1', configMapManifest)).rejects.toMatchObject({
      name: 'CreateResourcesError',
      statusCode: 409,
      failedResource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'config', namespace: 'ns1' },
      createdResources: [],
    });
    expect(client.findResource).toHaveBeenCalledExactlyOnceWith('v1', 'ConfigMap');
    expect(client.collectionPath).toHaveBeenCalledExactlyOnceWith('v1', 'configmaps', 'ns1');
    expect(client.createDocument).toHaveBeenCalledExactlyOnceWith(path, {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name: 'config', namespace: 'ns1' },
    });
    expect(window.showNotification).not.toHaveBeenCalled();
  });

  test('reports prior cluster-scoped creations when a later manifest requires an omitted namespace', async () => {
    const apiVersion = 'rbac.authorization.k8s.io/v1';
    const path = `/apis/${apiVersion}/clusterroles`;
    vi.mocked(client.findResource)
      .mockResolvedValueOnce({ name: 'clusterroles', namespaced: false })
      .mockResolvedValueOnce(configMapResource);
    vi.mocked(client.collectionPath).mockReturnValue(path);
    vi.mocked(client.createDocument).mockResolvedValue({
      apiVersion,
      kind: 'ClusterRole',
      metadata: { name: 'role', uid: 'uid1' },
    });
    const manifests = [
      `apiVersion: ${apiVersion}\nkind: ClusterRole\nmetadata: {name: role}\nrules: []`,
      configMapManifest,
    ].join('\n---\n');

    await expect(manager.createResources(context.name, undefined, manifests)).rejects.toMatchObject({
      name: 'CreateResourcesError',
      message: expect.stringContaining('A destination namespace is required'),
      failedResource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'config', namespace: undefined },
      createdResources: [
        { contextName: context.name, apiVersion, kind: 'ClusterRole', name: 'role', uid: 'uid1', namespace: undefined },
      ],
    });
    expect(client.findResource).toHaveBeenCalledTimes(2);
    expect(client.findResource).toHaveBeenNthCalledWith(1, apiVersion, 'ClusterRole');
    expect(client.findResource).toHaveBeenNthCalledWith(2, 'v1', 'ConfigMap');
    expect(client.collectionPath).toHaveBeenCalledExactlyOnceWith(apiVersion, 'clusterroles', undefined);
    expect(client.createDocument).toHaveBeenCalledOnce();
  });

  test('reports prior creations when a later manifest has non-string identity fields', async () => {
    const namespace = 'ns1';
    vi.mocked(client.findResource).mockResolvedValue(configMapResource);
    vi.mocked(client.collectionPath).mockReturnValue('/api/v1/namespaces/ns1/configmaps');
    vi.mocked(client.createDocument).mockResolvedValue({
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name: 'config', namespace, uid: 'uid1' },
    });
    const manifests = [
      configMapManifest,
      'apiVersion: v1\nkind: {toString: null}\nmetadata: {name: {toString: null}, generateName: {toString: null}}',
    ].join('\n---\n');

    await expect(manager.createResources(context.name, namespace, manifests)).rejects.toMatchObject({
      name: 'CreateResourcesError',
      message: `Failed to create resource ${namespace}/<unnamed> in ${context.name}: Each resource must specify apiVersion and kind`,
      failedResource: { apiVersion: 'v1', kind: undefined, name: undefined, generateName: undefined, namespace },
      createdResources: [
        { contextName: context.name, apiVersion: 'v1', kind: 'ConfigMap', name: 'config', uid: 'uid1', namespace },
      ],
    });
    expect(client.findResource).toHaveBeenCalledExactlyOnceWith('v1', 'ConfigMap');
    expect(client.createDocument).toHaveBeenCalledOnce();
  });

  test('rejects an invalid apiVersion before discovering resources', async () => {
    await expect(
      manager.createResources(
        context.name,
        'ns1',
        'apiVersion: apps//v1\nkind: Deployment\nmetadata: {name: deployment}',
      ),
    ).rejects.toMatchObject({
      name: 'CreateResourcesError',
      message: expect.stringContaining('Invalid Kubernetes apiVersion "apps//v1"'),
      failedResource: { apiVersion: 'apps//v1', kind: 'Deployment', name: 'deployment', namespace: 'ns1' },
      createdResources: [],
    });
    expect(client.findResource).not.toHaveBeenCalled();
  });

  test('rejects an invalid destination namespace before creating a client', async () => {
    await expect(manager.createResources(context.name, 'Invalid', configMapManifest)).rejects.toThrow(
      'Invalid Kubernetes namespace "Invalid"',
    );
    expect(KubeConfig.prototype.makeApiClient).not.toHaveBeenCalled();
  });
});
