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

import type { KubernetesListObject, KubernetesObject } from '@kubernetes/client-node';
import { CustomObjectsApi } from '@kubernetes/client-node';
import type {
  ApiGroupList,
  ApiResourceList,
  ResourceUpdateStatus,
} from '@podman-desktop/kubernetes-dashboard-extension-api';

import type { KubeConfigSingleContext } from '/@/types/kubeconfig-single-context.js';
import type { ResourceInformerFactory } from './resource-factory.js';
import type { ContextPermissionsRequest } from '/@/manager/context-permissions-checker.js';
import { ResourceInformer } from '/@/types/resource-informer.js';

export interface ApiDiscovery {
  getApiVersions(): Promise<ApiGroupList>;
  getApiResources(groupVersion: string): Promise<ApiResourceList>;
}

interface DiscoveredResource {
  kind: string;
  group: string;
  version: string;
  plural: string;
  namespaced: boolean;
}

/** A list/watch factory scoped to the group, version and resource served by one cluster. */
export class CustomResourceFactory implements ResourceInformerFactory {
  private constructor(private readonly resource: DiscoveredResource) {}

  static async resolve(
    discovery: ApiDiscovery,
    resourceName: string,
  ): Promise<CustomResourceFactory | ResourceUpdateStatus | undefined> {
    const separator = resourceName.indexOf('.');
    if (separator <= 0 || separator === resourceName.length - 1 || resourceName.includes('/')) {
      return undefined;
    }
    const plural = resourceName.slice(0, separator);
    const groupName = resourceName.slice(separator + 1);
    const { groups } = await discovery.getApiVersions();
    const group = groups.find(g => g.name === groupName);
    if (!group) {
      return 'resource-not-found';
    }
    const versions = new Set([
      ...(group.preferredVersion ? [group.preferredVersion.version] : []),
      ...group.versions.map(v => v.version),
    ]);
    let discoveryError: unknown;
    let resourceFound = false;
    for (const version of versions) {
      let resources: ApiResourceList;
      try {
        resources = await discovery.getApiResources(`${groupName}/${version}`);
      } catch (error: unknown) {
        discoveryError = error;
        continue;
      }
      const resource = resources.resources.find(r => r.name === plural);
      if (!resource) continue;
      resourceFound = true;
      if (!resource.verbs.includes('list') || !resource.verbs.includes('watch')) continue;
      return new CustomResourceFactory({
        group: groupName,
        version,
        plural,
        kind: resource.kind,
        namespaced: resource.namespaced,
      });
    }
    if (discoveryError) throw discoveryError;
    return resourceFound ? undefined : 'resource-not-found';
  }

  permissionRequest(namespace: string): ContextPermissionsRequest {
    const { group, plural, namespaced } = this.resource;
    return {
      attrs: { verb: 'watch', group, resource: plural, namespace: namespaced ? namespace : undefined },
      additionalVerbs: ['list'],
      resources: [`${plural}.${group}`],
    };
  }

  createInformer(kubeconfig: KubeConfigSingleContext): ResourceInformer<KubernetesObject> {
    const apiClient = kubeconfig.getKubeConfig().makeApiClient(CustomObjectsApi);
    const { group, version, plural, kind, namespaced } = this.resource;
    let path: string;
    let listFn: () => Promise<KubernetesListObject<KubernetesObject>>;
    if (namespaced) {
      const namespace = kubeconfig.getNamespace();
      path = `/apis/${group}/${version}/namespaces/${namespace}/${plural}`;
      listFn = (): Promise<KubernetesListObject<KubernetesObject>> =>
        apiClient.listNamespacedCustomObject({ group, version, namespace, plural }) as Promise<
          KubernetesListObject<KubernetesObject>
        >;
    } else {
      path = `/apis/${group}/${version}/${plural}`;
      listFn = (): Promise<KubernetesListObject<KubernetesObject>> =>
        apiClient.listClusterCustomObject({ group, version, plural }) as Promise<
          KubernetesListObject<KubernetesObject>
        >;
    }
    return new ResourceInformer<KubernetesObject>({
      kubeconfig,
      path,
      listFn,
      kind,
      // the informer reports its events with the name of the resource, as `<plural>.<group>`
      plural: `${plural}.${group}`,
    });
  }
}
