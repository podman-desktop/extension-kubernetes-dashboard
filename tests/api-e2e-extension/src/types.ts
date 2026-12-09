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

import type {
  ConnectOptions,
  PatchResourcesOptions,
  ResourceUpdateOptions,
} from '@podman-desktop/kubernetes-dashboard-extension-api';

export interface BridgeConfig {
  handshakeFile: string;
  token: string;
}

export interface ConnectRequest {
  contextName: string;
  options?: ConnectOptions;
}

export interface PatchResourcesRequest {
  yamlDocuments: string;
  options?: PatchResourcesOptions;
}

export interface CreateResourcesRequest {
  contextName: string;
  namespace?: string;
  yamlDocuments: string;
}

export interface DeleteResourceRequest {
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
}

export type SubscriptionType = 'contexts-health' | 'contexts-permissions' | 'resources-count' | 'resource-update';

export interface SubscriptionRequest {
  options?: ResourceUpdateOptions;
  timeoutMs?: number;
  type: SubscriptionType;
}

export interface PatchSubresourceRequest {
  apiVersion: string;
  resource: string;
  name: string;
  subresource: string;
  body: object;
  namespace?: string;
}
