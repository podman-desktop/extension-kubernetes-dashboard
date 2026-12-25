/**********************************************************************
 * Copyright (C) 2025 - 2026 Red Hat, Inc.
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

import type { Disposable } from '@podman-desktop/api';

export interface ContextHealth {
  contextName: string;
  // is the health of the cluster being checked?
  checking: boolean;
  // was the health check successful?
  reachable: boolean;
  // is one of the informers marked offline (disconnect after being connected, the cache still being populated)
  offline: boolean;
  // description in case of error (other than health check)
  // currently detected errors:
  // - user.exec.command not found
  errorMessage?: string;
}

/**
 * Patch strategy for Kubernetes resource operations.
 *
 * - `'merge-patch'` — `application/merge-patch+json` (RFC 7386)
 * - `'strategic-merge-patch'` — `application/strategic-merge-patch+json` (Kubernetes-specific)
 * - `'server-side-apply'` — `application/apply-patch+yaml` (server-side field management)
 */
export type PatchStrategyType = 'merge-patch' | 'strategic-merge-patch' | 'server-side-apply';

export interface PatchResourcesOptions {
  /**
   * The patch strategy to use. Defaults to `'server-side-apply'` for recognized custom resources
   * and `'strategic-merge-patch'` otherwise.
   */
  strategy?: PatchStrategyType;
  /**
   * The field manager name for server-side field ownership tracking.
   * Defaults to `'kubernetes-dashboard'`.
   */
  fieldManager?: string;
}

export interface ContextsHealthsInfo {
  healths: ContextHealth[];
}

export interface ContextPermission {
  contextName: string;
  // the resource name is a generic string type and not a string literal type, as we want to handle CRDs names
  resourceName: string;
  // permitted if allowed and not denied
  // > When multiple authorization modules are configured, each is checked in sequence.
  // > If any authorizer approves or denies a request, that decision is immediately returned
  // > and no other authorizer is consulted. If all modules have no opinion on the request,
  // > then the request is denied. An overall deny verdict means that the API server rejects
  // > the request and responds with an HTTP 403 (Forbidden) status.
  // (source: https://kubernetes.io/docs/reference/access-authn-authz/authorization/)
  permitted: boolean;
  // A free-form and optional text reason for the resource being allowed or denied.
  // We cannot rely on having a reason for every request.
  // For exemple on Kind cluster, a reason is given only when the access is allowed, no reason is done for denial.
  reason?: string;
}

export interface ContextsPermissionsInfo {
  permissions: ContextPermission[];
}

export interface ResourceCount {
  contextName: string;
  resourceName: string;
  count: number;
}

export interface ResourcesCountInfo {
  counts: ResourceCount[];
}

/**
 * Options for subscribing to resource updates.
 */
export interface ResourceUpdateOptions {
  /**
   * A built-in name such as `pods`, or a qualified `<plural>.<group>` such as
   * `catalogsources.operators.coreos.com`. Qualified names select a top-level resource
   * supporting list and watch on the subscribed context. Namespaced resources follow
   * that context's namespace. Updates identify the full list by the requested name.
   */
  resourceName: string;
  /**
   * The context name to subscribe to. If not set, defaults to the current context.
   */
  contextName?: string;
}

/**
 * A Kubernetes resource object.
 * Consumer extensions should cast items to specific types from `@kubernetes/client-node`
 * (e.g., `items as V1Pod[]` for `'pods'` resources).
 */
export interface KubernetesObject {
  apiVersion?: string;
  kind?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Status reported when API discovery confirms the requested qualified resource is absent. */
export type ResourceUpdateStatus = 'resource-not-found';

/**
 * The identity reported in {@link CreateResourcesError.failedResource}.
 * The error includes this object even when the manifest fails validation.
 * Missing fields and non-string values are reported as `undefined`.
 */
export interface ResourceToCreate {
  apiVersion?: string;
  kind?: string;
  name?: string;
  generateName?: string;
  namespace?: string;
}

export interface ResourceTarget {
  contextName: string;
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
}

/** The server-assigned identity of a created resource. */
export interface CreatedResource extends ResourceTarget {
  uid: string;
}

/** A rejected creation. Check `error.name === 'CreateResourcesError'` at runtime. */
export interface CreateResourcesError extends ApiResourceError {
  readonly contextName: string;
  readonly failedResource: ResourceToCreate;
  readonly createdResources: readonly CreatedResource[];
  readonly cause: unknown;
}

/**
 * Resource items for a specific context and resource type.
 */
export interface ContextResourceItems {
  contextName?: string;
  resourceName: string;
  items: readonly KubernetesObject[];
  /**
   * Set to `resource-not-found` when discovery confirms the qualified resource
   * is absent in this context. The subscription remains active.
   * A later subscription for the same resource and context retries discovery.
   */
  status?: ResourceUpdateStatus;
}

/**
 * The payload for resource update events.
 */
export interface ResourceUpdateInfo {
  resources: ContextResourceItems[];
}

/**
 * The subscriber for the events emitted by the Kubernetes Dashboard extension.
 */
export interface KubernetesDashboardSubscriber {
  /**
   * Subscribes to the events emitted every time the health of the contexts changes.
   */
  onContextsHealth(listener: (event: ContextsHealthsInfo) => void): Disposable;

  /**
   * Subscribes to the events emitted every time the permissions of the contexts change.
   */
  onContextsPermissions(listener: (event: ContextsPermissionsInfo) => void): Disposable;

  /**
   * Subscribes to the events emitted every time the resources count changes.
   */
  onResourcesCount(listener: (event: ResourcesCountInfo) => void): Disposable;

  /**
   * Subscribes to the events emitted every time the resources of the specified type are updated.
   *
   * The listener receives the full list of resources for the specified resource type and context.
   * An initial event is emitted immediately with the current cached data.
   *
   * Consumer extensions should cast the received items to specific types from `@kubernetes/client-node`
   * (e.g., `items as V1Pod[]` for `'pods'` resources).
   */
  onResourceUpdate(options: ResourceUpdateOptions, listener: (event: ResourceUpdateInfo) => void): Disposable;

  /**
   * Disposes the subscriber and unsubscribes from all the events emitted by the Kubernetes Dashboard extension.
   */
  dispose(): void;
}

/**
 * The API for the Kubernetes Dashboard extension.
 *
 * How to use it from your extension:
 *
 * ```typescript
 * import * as extensionApi from '@podman-desktop/api';
 *
 * export async function activate(extensionContext: ExtensionContext): Promise<void> {
 *   const didChangeSubscription = extensionApi.extensions.onDidChange(() => {
 *    const api = extensionApi.extensions.getExtension<KubernetesDashboardExtensionApi>('podman-desktop.kubernetes-dashboard')?.exports;
 *    if (api) {
 *      const subscriber = api.getSubscriber();
 *      // dispose the subscriber when the extension is deactivated
 *      extensionContext.subscriptions.push(subscriber);
 *      // stop being notified when the extension is changed
 *      didChangeSubscription.dispose();
 *    }
 *  });
 *  // stop being notified when the extension is deactivated
 *  extensionContext.subscriptions.push(didChangeSubscription);
 * }
 * ```
 */
export interface KubernetesDashboardExtensionApi {
  /**
   * Returns a subscriber for the events emitted by the Kubernetes Dashboard extension.
   *
   * The subscriber is used to subscribe to the events emitted by the Kubernetes Dashboard extension.
   */
  getSubscriber(): KubernetesDashboardSubscriber;

  /**
   * Creates Kubernetes resources sequentially in YAML document order, including custom resources.
   * Accepts one or more manifests separated by `---`.
   * Each manifest must specify `apiVersion` and `kind`. A destination namespace is required for
   * namespaced kinds and overrides the manifest namespace. Cluster-scoped kinds ignore it.
   * Returns server-assigned identities in creation order. The destination stays fixed for the batch.
   * On the first failure, rejects with a {@link CreateResourcesError} describing the failed resource
   * and all confirmed creations. A conflict (HTTP 409) leaves the existing object untouched.
   * Successful creations are kept and failures reach the caller without Dashboard notifications.
   * An unknown context, invalid supplied namespace, or YAML syntax error rejects before any manifest
   * is attempted. If the destination namespace is omitted, the batch stops at the first namespaced
   * manifest and reports any earlier cluster-scoped creations. After a transport failure, check
   * the failed resource on the server before retrying.
   */
  createResources(
    contextName: string,
    namespace: string | undefined,
    yamlDocuments: string,
  ): Promise<CreatedResource[]>;

  /**
   * Patches Kubernetes resources.
   *
   * Accepts one or more YAML documents (separated by `---`) describing the resources to patch.
   * Each resource must have `apiVersion`, `kind`, and `metadata.name` set.
   * All resource patches are attempted. Successful patches are not rolled back when another patch fails.
   * Errors are reported to the caller without displaying dashboard notifications.
   *
   * @param yamlDocuments - The YAML documents describing the resources to patch.
   * @param options - Options controlling patch strategy and field manager.
   * @throws {Error} If there is no current context or the YAML documents cannot be parsed.
   * @throws {AggregateError} If any resource patches fail, with their failures in `errors`, in document order.
   * API-server failures are {@link ApiResourceError} instances exposing `statusCode` and `retryAfter`.
   * Transport and per-resource validation failures retain their original errors.
   */
  patchResources(yamlDocuments: string, options?: PatchResourcesOptions): Promise<void>;

  /**
   * Patches a Kubernetes subresource using a merge patch.
   *
   * Builds the subresource URL from the provided parameters and sends a raw HTTP PATCH
   * with content-type `application/merge-patch+json`.
   * Rejects unsafe path components and times out after 10 seconds of request inactivity.
   * A transport failure does not prove the patch was unapplied; check server state before retrying.
   * Errors are reported to the caller without displaying dashboard notifications.
   *
   * @param apiVersion - The API version (e.g., 'v1', 'certificates.k8s.io/v1').
   * @param resource - The resource plural name (e.g., 'pods', 'certificatesigningrequests').
   * @param name - The name of the resource.
   * @param subresource - The subresource to patch (e.g., 'status', 'approval', 'scale').
   * @param body - The patch body object.
   * @param namespace - The namespace of the resource. Omit for cluster-scoped resources.
   * @throws {Error} If target components are invalid or the request fails or times out.
   * @throws {ApiResourceError} On a non-2xx API-server response, exposing `statusCode`
   * and `retryAfter`, with the response body included in the error message when provided.
   */
  patchSubresource(
    apiVersion: string,
    resource: string,
    name: string,
    subresource: string,
    body: object,
    namespace?: string,
  ): Promise<void>;

  /**
   * Deletes a Kubernetes resource.
   *
   * Resolves when the API server accepts the deletion; finalizers may delay removal.
   * Errors are reported to the caller without displaying dashboard confirmations or notifications.
   *
   * @param apiVersion - The API version of the resource (e.g., 'v1', 'apps/v1').
   * @param kind - The kind of the resource to delete (e.g., 'Pod', 'Deployment').
   * @param name - The name of the resource to delete.
   * @param namespace - For namespaced resources, defaults to the current context's namespace when omitted,
   * or `default` if that context has no namespace. Ignored for cluster-scoped resources.
   * @throws {Error} If there is no current context, the resource kind cannot be deleted,
   * or validation or transport fails.
   * @throws {ApiResourceError} On an unsuccessful API-server response, exposing `statusCode`
   * and `retryAfter` when provided.
   */
  deleteResource(apiVersion: string, kind: string, name: string, namespace?: string): Promise<void>;

  readonly contexts: typeof contexts;

  /**
   * Returns the list of API groups/versions served by the Kubernetes API server.
   *
   * The returned value maps the value returned by the `/apis` endpoint directly.
   */
  getApiVersions(): Promise<ApiGroupList>;

  /**
   * Returns the list of resources for a specific API group/version.
   *
   * The returned value maps the value returned by the `/apis/<groupVersion>` or `/api/<version>` endpoint directly.
   *
   * On non-2xx responses, rejects with an {@link ApiResourceError} exposing `statusCode` and `retryAfter`.
   *
   * @param groupVersion - The group/version to get resources for (e.g., 'v1', 'apps/v1').
   * @param options - Optional request options.
   */
  getApiResources(groupVersion: string, options?: ApiResourceRequestOptions): Promise<ApiResourceList>;
}

/**
 * Options for {@link KubernetesDashboardExtensionApi.getApiResources}.
 */
export interface ApiResourceRequestOptions {
  /**
   * Request timeout in milliseconds. Defaults to 10 000 ms.
   */
  timeoutMs?: number;
}

/**
 * Shape of an API-server error exposing the HTTP status and retry information.
 *
 * Check `error.name` to identify it at runtime:
 *
 * ```ts
 * try {
 *   await api.getApiResources('apps/v1');
 * } catch (error) {
 *   if (error instanceof Error && error.name === 'ApiResourceError') {
 *     const { statusCode, retryAfter } = error as ApiResourceError;
 *   }
 * }
 * ```
 */
export interface ApiResourceError extends Error {
  readonly statusCode: number | undefined;
  readonly retryAfter: string | undefined;
}

/**
 * A version of an API group.
 */
export interface ApiGroupVersion {
  groupVersion: string;
  version: string;
}

/**
 * An API group served by the Kubernetes API server.
 */
export interface ApiGroup {
  name: string;
  versions: ApiGroupVersion[];
  preferredVersion?: ApiGroupVersion;
}

/**
 * The list of API groups served by the Kubernetes API server.
 */
export interface ApiGroupList {
  groups: ApiGroup[];
}

/**
 * A resource served by a specific API group/version.
 */
export interface ApiResource {
  name: string;
  singularName: string;
  namespaced: boolean;
  kind: string;
  verbs: string[];
  shortNames?: string[];
  categories?: string[];
  group?: string;
  version?: string;
  storageVersionHash?: string;
}

/**
 * The list of resources served by a specific API group/version.
 */
export interface ApiResourceList {
  groupVersion: string;
  resources: ApiResource[];
}

/**
 * Options for the connect operation.
 */
export interface ConnectOptions {
  /**
   * The resources (pods, deployments, etc) to connect to. By default, connects to all resources managed by the Dashboard extension.
   */
  resources?: string[];
}

/**
 * Namespace for Kubernetes contexts operations.
 */
export namespace contexts {
  /**
   * Connects to a Kubernetes context.
   *
   * @param contextName - The name of the context to connect to.
   * @param options - The options for the connect operation.
   */
  export function connect(contextName: string, options?: ConnectOptions): Promise<void>;
}
