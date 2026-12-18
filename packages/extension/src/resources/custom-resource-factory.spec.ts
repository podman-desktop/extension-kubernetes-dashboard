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

import { CustomObjectsApi, type KubernetesObject } from '@kubernetes/client-node';
import type { ApiResource, ApiResourceList } from '@podman-desktop/kubernetes-dashboard-extension-api';
import { assert, expect, test, vi, type Mocked } from 'vitest';

import { type ApiDiscovery, CustomResourceFactory } from './custom-resource-factory.js';
import type { KubeConfigSingleContext } from '/@/types/kubeconfig-single-context.js';
import { ResourceInformer } from '/@/types/resource-informer.js';

vi.mock(import('/@/types/resource-informer.js'));

const group = 'operators.coreos.com';
const plural = 'catalogsources';
const resourceName = `${plural}.${group}`;
const resource: ApiResource = {
  name: plural,
  singularName: 'catalogsource',
  namespaced: true,
  kind: 'CatalogSource',
  verbs: ['list', 'watch'],
};

function discovery(versions: Record<string, ApiResource[]>): Mocked<ApiDiscovery> {
  return {
    getApiVersions: vi.fn().mockResolvedValue({
      groups: [
        {
          name: group,
          preferredVersion: { version: 'v2' },
          versions: ['v1', 'v2', 'v1alpha1'].map(version => ({ version })),
        },
      ],
    }),
    getApiResources: vi.fn(async (groupVersion: string): Promise<ApiResourceList> => ({
      groupVersion,
      resources: versions[groupVersion] ?? [],
    })),
  };
}

test('tries the preferred version first, then remaining versions in server order until list and watch are supported', async () => {
  const api = discovery({
    [`${group}/v1`]: [{ ...resource, verbs: ['list'] }],
    [`${group}/v1alpha1`]: [resource],
  });
  await expect(CustomResourceFactory.resolve(api, resourceName)).resolves.toBeInstanceOf(CustomResourceFactory);
  expect(api.getApiResources.mock.calls.flat()).toEqual(['v2', 'v1', 'v1alpha1'].map(v => `${group}/${v}`));
});

test('falls back when an advertised version is unavailable', async () => {
  const api = discovery({ [`${group}/v1`]: [resource] });
  api.getApiResources.mockRejectedValueOnce(new Error('unavailable'));
  await expect(CustomResourceFactory.resolve(api, resourceName)).resolves.toBeInstanceOf(CustomResourceFactory);
});

test.each(['catalogsources.missing', resourceName])('reports %s absent after successful discovery', async name => {
  const api = discovery({ [`${group}/v2`]: [{ ...resource, name: `${plural}/status` }] });
  await expect(CustomResourceFactory.resolve(api, name)).resolves.toBe('resource-not-found');
});

test('propagates a failed lookup when discovery cannot confirm absence', async () => {
  const api = discovery({});
  const error = new Error('version discovery unavailable');
  api.getApiResources.mockRejectedValueOnce(error);
  await expect(CustomResourceFactory.resolve(api, resourceName)).rejects.toBe(error);
});

test.each([
  ['pods', resource],
  [resourceName, { ...resource, verbs: ['create'] }],
  [resourceName, { ...resource, verbs: ['watch'] }],
  [`${plural}/status.${group}`, { ...resource, name: `${plural}/status` }],
])('rejects unsupported resource %s (%o)', async (name, entry) => {
  await expect(CustomResourceFactory.resolve(discovery({ [`${group}/v2`]: [entry] }), name)).resolves.toBeUndefined();
});

test.each([true, false])('uses discovered scope for permissions, list and watch (namespaced=%s)', async namespaced => {
  const api = discovery({ [`${group}/v2`]: [{ ...resource, namespaced }] });
  const factory = await CustomResourceFactory.resolve(api, resourceName);
  assert(factory instanceof CustomResourceFactory);
  expect(api.getApiResources).toHaveBeenCalledExactlyOnceWith(`${group}/v2`);
  const namespace = namespaced ? 'olm' : undefined;
  expect(factory.permissionRequest('olm')).toEqual({
    attrs: { verb: 'watch', group, resource: plural, namespace },
    additionalVerbs: ['list'],
    resources: [resourceName],
  });
  const list = { items: [], metadata: { resourceVersion: '123' } };
  const client = {
    listNamespacedCustomObject: vi.fn().mockResolvedValue(list),
    listClusterCustomObject: vi.fn().mockResolvedValue(list),
  };
  const makeApiClient = vi.fn().mockReturnValue(client);
  const kubeconfig = {
    getNamespace: () => 'olm',
    getKubeConfig: () => ({ makeApiClient }),
  } as unknown as KubeConfigSingleContext;
  factory.createInformer(kubeconfig);
  expect(makeApiClient).toHaveBeenCalledWith(CustomObjectsApi);
  const options = vi.mocked(ResourceInformer<KubernetesObject>).mock.lastCall![0];
  expect(options).toMatchObject({
    kubeconfig,
    path: `/apis/${group}/v2/${namespaced ? 'namespaces/olm/' : ''}${plural}`,
    plural: resourceName,
    kind: resource.kind,
  });
  await expect(options.listFn()).resolves.toBe(list);
  expect(client.listNamespacedCustomObject.mock.calls).toEqual(
    namespaced ? [[{ group, version: 'v2', plural, namespace }]] : [],
  );
  expect(client.listClusterCustomObject.mock.calls).toEqual(namespaced ? [] : [[{ group, version: 'v2', plural }]]);
});
