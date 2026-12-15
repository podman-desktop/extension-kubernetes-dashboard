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

import { injectable } from 'inversify';

@injectable()
export class KubernetesApiValidator {
  /**
   * Accepts a version such as `v1` or a group/version such as `networking.k8s.io/v1`.
   * Both parts allow lowercase letters, digits, and hyphens. The group also allows dots.
   * Each part must start and end with a lowercase letter or digit.
   */
  validateApiVersion(apiVersion: string): void {
    const groupAndVersion = /^(?:[a-z0-9](?:[-.a-z0-9]*[a-z0-9])?\/)?[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;
    if (apiVersion.search(groupAndVersion) === -1) {
      throw new Error(`Invalid Kubernetes apiVersion ${JSON.stringify(apiVersion)}`);
    }
  }

  validateNamespace(namespace: string): void {
    if (namespace.length > 63 || namespace.search(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/) === -1) {
      throw new Error(`Invalid Kubernetes namespace ${JSON.stringify(namespace)}`);
    }
  }

  validateGroupVersion(groupVersion: string): void {
    for (const part of groupVersion.split('/')) {
      if (part === '' || part === '.' || part === '..') {
        throw new Error(`invalid groupVersion: ${JSON.stringify(groupVersion)}`);
      }
    }
  }

  validateSubresourcePathSegment(segment: string): void {
    if (!segment || segment === '.' || segment === '..' || segment.search(/[/\\?#%\s]/) !== -1) {
      throw new Error(`patch subresource: invalid path segment ${JSON.stringify(segment)}`);
    }
  }
}
