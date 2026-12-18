/**********************************************************************
 * Copyright (C) 2024 - 2026 Red Hat, Inc.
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

import {
  ApisApi,
  ApiException,
  CoreV1Event,
  HttpMethod,
  KubeConfig,
  KubernetesObjectApi,
  loadAllYaml,
  PatchStrategy,
  V1Ingress,
  V1Status,
  type KubernetesObject,
  type ObjectCache,
  type V1APIResource,
} from '@kubernetes/client-node';
import { request as httpRequest } from 'node:http';

import type {
  IDisposable,
  TargetRef,
  Endpoint,
  V1Route,
  KubernetesTroubleshootingInformation,
  ContextsApi,
  ApplyResourcesOptions,
} from '@kubernetes-dashboard/channels';
import { kubernetes, TelemetryLogger, window } from '@podman-desktop/api';
import * as jsYaml from 'js-yaml';

import type { Event } from '/@/types/emitter.js';
import { Emitter } from '/@/types/emitter.js';
import { ConfigmapsResourceFactory } from '/@/resources/configmaps-resource-factory.js';
import type { ContextHealthState } from './context-health-checker.js';
import { ContextHealthChecker } from './context-health-checker.js';
import type { ContextPermissionResult } from './context-permissions-checker.js';
import { ContextPermissionsChecker } from './context-permissions-checker.js';
import { ContextResourceRegistry } from '/@/registry/context-resource-registry.js';
import type { CurrentChangeEvent, DispatcherEvent } from './contexts-dispatcher.js';
import { ContextsDispatcher } from './contexts-dispatcher.js';
import { CustomResourceFactory } from '/@/resources/custom-resource-factory.js';
import { CronjobsResourceFactory } from '/@/resources/cronjobs-resource-factory.js';
import { DeploymentsResourceFactory } from '/@/resources/deployments-resource-factory.js';
import { EventsResourceFactory } from '/@/resources/events-resource-factory.js';
import { IngressesResourceFactory } from '/@/resources/ingresses-resource-factory.js';
import { JobsResourceFactory } from '/@/resources/jobs-resource-factory.js';
import type { KubeConfigSingleContext } from '/@/types/kubeconfig-single-context.js';
import { NodesResourceFactory } from '/@/resources/nodes-resource-factory.js';
import { PodsResourceFactory } from '/@/resources/pods-resource-factory.js';
import { PVCsResourceFactory } from '/@/resources/pvcs-resource-factory.js';
import type { ResourceFactory, SelectorOptions } from '/@/resources/resource-factory.js';
import { ResourceFactoryHandler } from '/@/manager/resource-factory-handler.js';
import type {
  CacheUpdatedEvent,
  ObjectDeletedEvent,
  OfflineEvent,
  ResourceInformer,
} from '/@/types/resource-informer.js';
import { RoutesResourceFactory } from '/@/resources/routes-resource-factory.js';
import { SecretsResourceFactory } from '/@/resources/secrets-resource-factory.js';
import { ServicesResourceFactory } from '/@/resources/services-resource-factory.js';
import { inject, injectable } from 'inversify';
import { NamespacesResourceFactory } from '/@/resources/namespaces-resource-factory.js';
import { EndpointSlicesResourceFactory } from '/@/resources/endpoint-slices-resource-factory.js';
import { DaemonSetsResourceFactory } from '/@/resources/daemonsets-resource-factory.js';
import { StatefulSetsResourceFactory } from '/@/resources/statefulsets-resource-factory.js';
import { ReplicaSetsResourceFactory } from '/@/resources/replicasets-resource-factory.js';
import { PVsResourceFactory } from '/@/resources/pvs-resource-factory.js';
import { StorageClassesResourceFactory } from '/@/resources/storage-classes-resource-factory.js';
import { ServiceAccountsResourceFactory } from '/@/resources/service-accounts-resource-factory.js';
import { RolesResourceFactory } from '/@/resources/roles-resource-factory.js';
import { RoleBindingsResourceFactory } from '/@/resources/role-bindings-resource-factory.js';
import { ClusterRolesResourceFactory } from '/@/resources/cluster-roles-resource-factory.js';
import { ClusterRoleBindingsResourceFactory } from '/@/resources/cluster-role-bindings-resource-factory.js';
import { EndpointsResourceFactory } from '/@/resources/endpoints-resource-factory.js';
import { NetworkPoliciesResourceFactory } from '/@/resources/network-policies-resource-factory.js';
import { IngressClassesResourceFactory } from '/@/resources/ingress-classes-resource-factory.js';
import { CertificateSigningRequestsResourceFactory } from '/@/resources/certificate-signing-requests-resource-factory.js';
import { HttpRoutesResourceFactory } from '/@/resources/httproutes-resource-factory.js';
import { GatewayClassesResourceFactory } from '/@/resources/gatewayclasses-resource-factory.js';
import { ResourceQuotasResourceFactory } from '/@/resources/resource-quotas-resource-factory.js';
import { GatewaysResourceFactory } from '/@/resources/gateways-resource-factory.js';
import { LimitRangesResourceFactory } from '/@/resources/limit-ranges-resource-factory.js';
import { PdbsResourceFactory } from '/@/resources/pdbs-resource-factory.js';
import { PriorityClassesResourceFactory } from '/@/resources/priority-classes-resource-factory.js';
import { RuntimeClassesResourceFactory } from '/@/resources/runtime-classes-resource-factory.js';
import { LeasesResourceFactory } from '/@/resources/leases-resource-factory.js';
import { MutatingWebhooksResourceFactory } from '/@/resources/mutating-webhooks-resource-factory.js';
import { ValidatingWebhooksResourceFactory } from '/@/resources/validating-webhooks-resource-factory.js';
import { HpasResourceFactory } from '/@/resources/hpas-resource-factory.js';
import { parseAllDocuments, stringify, type Tags } from 'yaml';
import { writeFile } from 'node:fs/promises';
import https from 'node:https';
import {
  ConnectOptions,
  ContextPermission,
  ResourceCount,
  type ApiGroupList,
  type ApiResourceList,
  type CreatedResource,
  type CreateResourcesError as CreateResourcesFailure,
  type KubernetesObject as PublicKubernetesObject,
  type ResourceToCreate,
  type ResourceUpdateStatus,
} from '@podman-desktop/kubernetes-dashboard-extension-api';
import { TelemetryLoggerSymbol } from '/@/inject/symbol.js';
import { KubernetesApiValidator } from './kubernetes-api-validator.js';
import { DEFAULT_FIELD_MANAGER, resolveResourcePatchOptions } from './resource-patch-options.js';

const HEALTH_CHECK_TIMEOUT_MS = 5_000;
const DEFAULT_NAMESPACE = 'default';
const LAZY_INFORMER_GRACE_PERIOD_MS = 30_000;

class ResourceObjectApi extends KubernetesObjectApi {
  async findResource(apiVersion: string, kind: string): Promise<V1APIResource> {
    const resource = await this.resource(apiVersion, kind);
    if (!resource || resource.name.includes('/')) {
      throw new Error(`Unrecognized API version and kind: ${apiVersion} ${kind}`);
    }
    return resource;
  }

  collectionPath(apiVersion: string, plural: string, namespace?: string): string {
    const root = this.apiVersionPath(apiVersion);
    return namespace === undefined ? `${root}/${plural}` : `${root}/namespaces/${namespace}/${plural}`;
  }

  async createDocument(path: string, body: KubernetesObject): Promise<PublicKubernetesObject> {
    const request = this.configuration.baseServer.makeRequestContext(path, HttpMethod.POST);
    request.setHeaderParam('Accept', 'application/json');
    request.setHeaderParam('Content-Type', 'application/json');
    request.setBody(JSON.stringify(body));
    // Generated models are selected by version and kind alone, so a custom kind that
    // shares its name with a built-in kind could otherwise lose fields.
    return this.requestPromise(request, 'KubernetesObject');
  }
}

function resolveCreateNamespace(resource: V1APIResource, namespace?: string): string | undefined {
  if (!resource.namespaced) {
    return undefined;
  }
  if (namespace === undefined) {
    throw new Error('A destination namespace is required for namespaced resources');
  }
  return namespace;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

interface DiscoveredWatch {
  checker?: ContextPermissionsChecker;
  status?: ResourceUpdateStatus;
}

interface ReachableContext {
  kubeConfig: KubeConfigSingleContext;
  options?: ConnectOptions;
  watches: Map<string, DiscoveredWatch>;
}

export class ApiResourceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number | undefined,
    readonly retryAfter: string | undefined,
  ) {
    super(message);
    this.name = 'ApiResourceError';
  }
}

class CreateResourcesError extends ApiResourceError implements CreateResourcesFailure {
  readonly cause: unknown;

  constructor(
    readonly contextName: string,
    readonly failedResource: ResourceToCreate,
    readonly createdResources: readonly CreatedResource[],
    cause: unknown,
  ) {
    const { kind, name, generateName, namespace } = failedResource;
    const detail = cause instanceof Error ? cause.message : String(cause);
    const resource = [namespace, name ?? generateName ?? '<unnamed>'].filter(Boolean).join('/');
    super(
      `Failed to create ${kind ?? 'resource'} ${resource} in ${contextName}: ${detail}`,
      cause instanceof ApiResourceError ? cause.statusCode : undefined,
      cause instanceof ApiResourceError ? cause.retryAfter : undefined,
    );
    this.name = 'CreateResourcesError';
    this.cause = cause;
  }
}

function normalizeApiError(error: unknown): unknown {
  return error instanceof ApiException
    ? new ApiResourceError(error.message, error.code, error.headers['retry-after'])
    : error;
}

/**
 * ContextsManager receives new KubeConfig updates
 * and manages the monitoring for each context of the KubeConfig.
 *
 * ContextsManager fire events when a context is deleted, and to forward the states of the health checkers, permission checkers and informers.
 *
 * ContextsManager exposes the current state of the health checkers, permission checkers and informers.
 */
@injectable()
export class ContextsManager implements ContextsApi {
  #resourceFactoryHandler: ResourceFactoryHandler;
  #dispatcher: ContextsDispatcher;
  #healthCheckers: Map<string, ContextHealthChecker>;
  #permissionsCheckers: ContextPermissionsChecker[];
  #informers: ContextResourceRegistry<ResourceInformer<KubernetesObject>>;
  #objectCaches: ContextResourceRegistry<ObjectCache<KubernetesObject>>;
  #grantedPermissions: ContextResourceRegistry<KubeConfigSingleContext>;
  #graceTimers: Map<string, NodeJS.Timeout>;
  #resourceSubscriptions: Map<string, Set<string>>;
  #reachableContexts = new Map<string, ReachableContext>();
  #currentContext?: KubeConfigSingleContext;
  #currentKubeConfig: KubeConfig;

  #onContextHealthStateChange = new Emitter<ContextHealthState>();
  onContextHealthStateChange: Event<ContextHealthState> = this.#onContextHealthStateChange.event;

  #onOfflineChange = new Emitter<void>();
  onOfflineChange: Event<void> = this.#onOfflineChange.event;

  #onContextPermissionResult = new Emitter<ContextPermissionResult>();
  onContextPermissionResult: Event<ContextPermissionResult> = this.#onContextPermissionResult.event;

  #onContextDelete = new Emitter<DispatcherEvent>();
  onContextDelete: Event<DispatcherEvent> = this.#onContextDelete.event;

  #onContextAdd = new Emitter<DispatcherEvent>();
  onContextAdd: Event<DispatcherEvent> = this.#onContextAdd.event;

  #onResourceUpdated = new Emitter<{ contextName: string; resourceName: string }>();
  onResourceUpdated: Event<{ contextName: string; resourceName: string }> = this.#onResourceUpdated.event;

  #onResourceCountUpdated = new Emitter<{ contextName: string; resourceName: string }>();
  onResourceCountUpdated: Event<{ contextName: string; resourceName: string }> = this.#onResourceCountUpdated.event;

  #onCurrentContextChange = new Emitter<void>();
  onCurrentContextChange: Event<void> = this.#onCurrentContextChange.event;

  #onObjectDeleted = new Emitter<{ contextName: string; resourceName: string; name: string; namespace: string }>();
  onObjectDeleted: Event<{ contextName: string; resourceName: string; name: string; namespace: string }> =
    this.#onObjectDeleted.event;

  #onEndpointsChange = new Emitter<void>();
  onEndpointsChange: Event<void> = this.#onEndpointsChange.event;

  @inject(TelemetryLoggerSymbol)
  protected telemetryLogger: TelemetryLogger;

  @inject(KubernetesApiValidator)
  protected kubernetesApiValidator: KubernetesApiValidator;

  constructor() {
    this.#currentKubeConfig = new KubeConfig();
    this.#resourceFactoryHandler = new ResourceFactoryHandler();
    for (const resourceFactory of this.getResourceFactories()) {
      this.#resourceFactoryHandler.add(resourceFactory);
    }
    // Add more resources here
    this.#healthCheckers = new Map<string, ContextHealthChecker>();
    this.#permissionsCheckers = [];
    this.#informers = new ContextResourceRegistry<ResourceInformer<KubernetesObject>>();
    this.#objectCaches = new ContextResourceRegistry<ObjectCache<KubernetesObject>>();
    this.#grantedPermissions = new ContextResourceRegistry<KubeConfigSingleContext>();
    this.#graceTimers = new Map<string, NodeJS.Timeout>();
    this.#resourceSubscriptions = new Map<string, Set<string>>();
    this.#dispatcher = new ContextsDispatcher();
    this.#dispatcher.onUpdate(this.onUpdate.bind(this));
    this.#dispatcher.onDelete(this.onDelete.bind(this));
    this.#dispatcher.onDelete((state: DispatcherEvent) => this.#onContextDelete.fire(state));
    this.#dispatcher.onAdd((state: DispatcherEvent) => this.#onContextAdd.fire(state));
    this.#dispatcher.onCurrentChange(this.onCurrentChange.bind(this));
  }

  get currentContext(): KubeConfigSingleContext | undefined {
    return this.#currentContext;
  }

  protected getResourceFactories(): ResourceFactory[] {
    return [
      new ConfigmapsResourceFactory(),
      new CronjobsResourceFactory(),
      new JobsResourceFactory(this),
      new DeploymentsResourceFactory(),
      new EndpointSlicesResourceFactory(this),
      new EventsResourceFactory(),
      new IngressesResourceFactory(this),
      new NamespacesResourceFactory(),
      new NodesResourceFactory(),
      new PodsResourceFactory(this),
      new PVCsResourceFactory(),
      new RoutesResourceFactory(this),
      new SecretsResourceFactory(),
      new ServicesResourceFactory(),
      new DaemonSetsResourceFactory(),
      new StatefulSetsResourceFactory(),
      new ReplicaSetsResourceFactory(),
      new PVsResourceFactory(),
      new StorageClassesResourceFactory(),
      new ServiceAccountsResourceFactory(),
      new RolesResourceFactory(),
      new RoleBindingsResourceFactory(),
      new ClusterRolesResourceFactory(),
      new ClusterRoleBindingsResourceFactory(),
      new EndpointsResourceFactory(),
      new NetworkPoliciesResourceFactory(),
      new IngressClassesResourceFactory(),
      new HttpRoutesResourceFactory(),
      new GatewayClassesResourceFactory(),
      new ResourceQuotasResourceFactory(),
      new GatewaysResourceFactory(),
      new LimitRangesResourceFactory(),
      new PdbsResourceFactory(),
      new PriorityClassesResourceFactory(),
      new RuntimeClassesResourceFactory(),
      new LeasesResourceFactory(),
      new MutatingWebhooksResourceFactory(),
      new ValidatingWebhooksResourceFactory(),
      new HpasResourceFactory(),
      new CertificateSigningRequestsResourceFactory(),
    ];
  }

  async update(kubeconfig: KubeConfig): Promise<void> {
    this.#currentKubeConfig = kubeconfig;
    this.#dispatcher.update(kubeconfig);
  }

  private async onUpdate(event: DispatcherEvent): Promise<void> {
    if (event.contextName === this.currentContext?.getKubeConfig().currentContext) {
      // the context being changed is the current one, we update the current context info
      this.#currentContext = event.config;
      this.#onCurrentContextChange.fire();
    }
    if (this.isMonitored(event.contextName)) {
      // we don't try to update the checkers, we recreate them
      return this.startMonitoring(event.config, event.contextName);
    }
  }

  private onDelete(state: DispatcherEvent): void {
    if (this.isMonitored(state.contextName)) {
      this.stopMonitoring(state.contextName);
      this.clearResourceSubscriptionsForContext(state.contextName);
    }
  }

  private async onCurrentChange(state: CurrentChangeEvent): Promise<void> {
    if (state.previous && this.isMonitored(state.previous)) {
      this.stopMonitoring(state.previous);
      this.clearResourceSubscriptionsForContext(state.previous);
    }
    if (state.current && state.currentConfig) {
      await this.startMonitoring(state.currentConfig, state.current);
    }
    this.#currentContext = state.currentConfig;
    this.#onCurrentContextChange.fire();
  }

  private onStateChange(state: ContextHealthState): void {
    this.#onContextHealthStateChange.fire(state);
  }

  private onPermissionResult(event: ContextPermissionResult): void {
    this.#onContextPermissionResult.fire(event);
  }

  private startInformerOnPermission(
    resource: string,
    event: ContextPermissionResult,
    connectOptions: ConnectOptions | undefined,
  ): void {
    if (connectOptions?.resources && !connectOptions.resources.includes(resource)) {
      return;
    }
    const contextName = event.kubeConfig.getKubeConfig().currentContext;
    const factory = this.#resourceFactoryHandler.getResourceFactoryByResourceName(resource);
    if (!factory) {
      throw new Error(
        `a permission for resource ${resource} has been received but no factory is handling it, this should not happen`,
      );
    }
    if (!factory.informer) {
      // no informer for this factory, skipping
      // (we may want to check permissions on some resource, without having to start an informer)
      return;
    }
    this.#grantedPermissions.set(contextName, resource, event.kubeConfig);
    if (factory.eagerStart) {
      this.createAndStartInformer(contextName, resource, event.kubeConfig);
    } else {
      const key = `${contextName}/${resource}`;
      const subs = this.#resourceSubscriptions.get(key);
      if (subs && subs.size > 0) {
        this.createAndStartInformer(contextName, resource, event.kubeConfig);
      }
    }
  }

  /* getHealthCheckersStates returns the current state of the health checkers */
  getHealthCheckersStates(): Map<string, ContextHealthState> {
    const result = new Map<string, ContextHealthState>();
    for (const [contextName, hc] of this.#healthCheckers.entries()) {
      result.set(contextName, hc.getState());
    }
    return result;
  }

  /* getPermissions returns the current permissions */
  getPermissions(): ContextPermission[] {
    return this.#permissionsCheckers.flatMap(permissionsChecker => permissionsChecker.getPermissions());
  }

  getResourcesCount(): ResourceCount[] {
    return this.#objectCaches.getAll().map(informer => ({
      contextName: informer.contextName,
      resourceName: informer.resourceName,
      count: informer.value.list().length,
    }));
  }

  // getActiveResourcesCount returns the count of filtered resources for each context/resource
  // when isActive is declared for a resource, and filtered with isActive
  getActiveResourcesCount(): ResourceCount[] {
    return this.#objectCaches
      .getAll()
      .map(informer => {
        const isActive = this.#resourceFactoryHandler.getResourceFactoryByResourceName(informer.resourceName)?.isActive;
        return isActive
          ? {
              contextName: informer.contextName,
              resourceName: informer.resourceName,
              count: informer.value.list().filter(isActive).length,
            }
          : undefined;
      })
      .filter(f => !!f);
  }

  // getResources returns the resources for the given contexts and resource name
  // if no context names are provided, the current context is used
  getResources(resourceName: string, contextName?: string): readonly KubernetesObject[] {
    const requestContextName = this.resolveResourceContextName(contextName);
    if (!requestContextName) return [];

    const cache = this.#objectCaches.get(requestContextName, resourceName);
    return cache?.list() ?? [];
  }

  getResourceUpdateStatus(resourceName: string, contextName?: string): ResourceUpdateStatus | undefined {
    const requestContextName = this.resolveResourceContextName(contextName);
    return requestContextName
      ? this.#reachableContexts.get(requestContextName)?.watches.get(resourceName)?.status
      : undefined;
  }

  private resolveResourceContextName(contextName: string | undefined): string | undefined {
    if (contextName) return contextName;
    return this.currentContext?.getKubeConfig().currentContext;
  }

  getResourceDetails(
    contextName: string,
    resourceName: string,
    name: string,
    namespace?: string,
  ): KubernetesObject | undefined {
    const value = this.#objectCaches.get(contextName, resourceName);
    return value?.get(name, namespace);
  }

  getResourceEvents(contextName: string, uid: string): CoreV1Event[] {
    return (
      this.#objectCaches
        .get(contextName, 'events')
        ?.list()
        .filter(o => this.isCoreV1Event(o))
        .filter(event => event.involvedObject.uid === uid) ?? []
    );
  }

  isCoreV1Event(resource: KubernetesObject): resource is CoreV1Event {
    return 'involvedObject' in resource;
  }

  /* dispose all disposable resources created by the instance */
  dispose(): void {
    this.disposeAllHealthChecks();
    this.disposeAllPermissionsCheckers();
    this.disposeAllInformers();
    for (const timer of this.#graceTimers.values()) {
      clearTimeout(timer);
    }
    this.#reachableContexts.clear();
    this.#graceTimers.clear();
    this.#resourceSubscriptions.clear();
    this.#onContextHealthStateChange.dispose();
    this.#onContextDelete.dispose();
  }

  async refreshContextState(contextName: string, connectOptions?: ConnectOptions): Promise<void> {
    if (connectOptions?.resources) {
      this.telemetryLogger.logUsage('refreshContextState.connectOptions.resources', {
        resources: connectOptions.resources,
      });
    }
    try {
      const config = this.#dispatcher.getKubeConfigSingleContext(contextName);
      await this.startMonitoring(config, contextName, connectOptions);
    } catch (e: unknown) {
      console.warn(`unable to refresh context ${contextName}`, String(e));
    }
  }

  // disposeAllHealthChecks disposes all health checks and removes them from registry
  private disposeAllHealthChecks(): void {
    for (const [contextName, healthChecker] of this.#healthCheckers.entries()) {
      healthChecker.dispose();
      this.#healthCheckers.delete(contextName);
    }
  }

  // disposeAllPermissionsCheckers disposes all permissions checkers and removes them from registry
  private disposeAllPermissionsCheckers(): void {
    for (const permissionChecker of this.#permissionsCheckers) {
      permissionChecker.dispose();
    }
    this.#permissionsCheckers = [];
  }

  // disposeAllInformers disposes all informers and removes them from registry
  private disposeAllInformers(): void {
    for (const informer of this.#informers.getAll()) {
      informer.value.dispose();
    }
  }

  getTroubleshootingInformation(): KubernetesTroubleshootingInformation {
    return {
      healthCheckers: Array.from(this.#healthCheckers.values())
        .map(healthChecker => healthChecker.getState())
        .map(state => ({
          contextName: state.contextName,
          checking: state.checking,
          reachable: state.reachable,
        })),
      permissionCheckers: this.#permissionsCheckers.flatMap(permissionChecker => permissionChecker.getPermissions()),
      informers: this.#informers.getAll().map(informer => ({
        contextName: informer.contextName,
        resourceName: informer.resourceName,
        isOffline: informer.value.isOffline(),
        objectsCount: this.#objectCaches.get(informer.contextName, informer.resourceName)?.list().length,
      })),
    };
  }

  private isMonitored(contextName: string): boolean {
    return this.#healthCheckers.has(contextName);
  }

  protected async startMonitoring(
    config: KubeConfigSingleContext,
    contextName: string,
    connectOptions?: ConnectOptions,
  ): Promise<void> {
    this.stopMonitoring(contextName);

    // register and start health checker
    const newHealthChecker = new ContextHealthChecker(config);
    this.#healthCheckers.set(contextName, newHealthChecker);
    newHealthChecker.onStateChange(this.onStateChange.bind(this));

    newHealthChecker.onReachable(async (state: ContextHealthState) => {
      // register and start permissions checker
      const previousPermissionsCheckers = this.#permissionsCheckers.filter(
        permissionChecker => permissionChecker.contextName === state.contextName,
      );
      for (const checker of previousPermissionsCheckers) {
        checker.dispose();
      }

      const context: ReachableContext = { kubeConfig: state.kubeConfig, options: connectOptions, watches: new Map() };
      this.#reachableContexts.set(contextName, context);
      for (const key of this.#resourceSubscriptions.keys()) {
        const separator = key.lastIndexOf('/');
        if (key.slice(0, separator) === contextName) {
          this.discoverSubscribedResource(contextName, key.slice(separator + 1), context);
        }
      }
      const namespace = state.kubeConfig.getNamespace();
      const permissionRequests = this.#resourceFactoryHandler.getPermissionsRequests(namespace);
      for (const permissionRequest of permissionRequests) {
        const newPermissionChecker = new ContextPermissionsChecker(
          state.kubeConfig,
          state.contextName,
          permissionRequest,
        );
        this.#permissionsCheckers.push(newPermissionChecker);
        newPermissionChecker.onPermissionResult(this.onPermissionResult.bind(this));

        newPermissionChecker.onPermissionResult((event: ContextPermissionResult) => {
          if (!event.permitted) {
            // if the user does not have watch permission, do not try to start informers on these resources
            return;
          }
          for (const resource of event.resources) {
            this.startInformerOnPermission(resource, event, connectOptions);
          }
        });
        await newPermissionChecker.start();
      }
    });
    await newHealthChecker.start({ timeout: HEALTH_CHECK_TIMEOUT_MS });
  }

  protected stopMonitoring(contextName: string): void {
    const healthChecker = this.#healthCheckers.get(contextName);
    healthChecker?.dispose();
    this.#healthCheckers.delete(contextName);
    const permissionsCheckers = this.#permissionsCheckers.filter(
      permissionChecker => permissionChecker.contextName === contextName,
    );
    for (const checker of permissionsCheckers) {
      checker.dispose();
    }
    this.#permissionsCheckers = this.#permissionsCheckers.filter(
      permissionChecker => permissionChecker.contextName !== contextName,
    );

    const contextInformers = this.#informers.getForContext(contextName);
    for (const informer of contextInformers) {
      informer.dispose();
    }
    this.#informers.removeForContext(contextName);
    this.#objectCaches.removeForContext(contextName);
    this.#grantedPermissions.removeForContext(contextName);
    const context = this.#reachableContexts.get(contextName);
    this.#reachableContexts.delete(contextName);
    this.clearGraceTimersForContext(contextName);
    for (const [resourceName, watch] of context?.watches ?? []) {
      if (watch.status) this.#onResourceUpdated.fire({ contextName, resourceName });
    }
  }

  private discoverSubscribedResource(contextName: string, resourceName: string, context: ReachableContext): void {
    const previousWatch = context.watches.get(resourceName);
    if (
      !resourceName.includes('.') ||
      (previousWatch && previousWatch.status !== 'resource-not-found') ||
      (context.options?.resources && !context.options.resources.includes(resourceName))
    ) {
      return;
    }
    const watch: DiscoveredWatch = {};
    context.watches.set(resourceName, watch);
    // Both the context and the subscription can be replaced while discovery or authorization is pending.
    const isCurrent = (): boolean =>
      this.#reachableContexts.get(contextName) === context && context.watches.get(resourceName) === watch;

    const kubeConfig = context.kubeConfig.getKubeConfig();
    CustomResourceFactory.resolve(
      {
        getApiVersions: () => this.getApiVersionsForKubeConfig(kubeConfig),
        getApiResources: groupVersion => this.getApiResourcesForKubeConfig(kubeConfig, groupVersion),
      },
      resourceName,
    )
      .then(async result => {
        if (!result || !isCurrent()) return;
        if (result === 'resource-not-found') {
          watch.status = result;
          this.#onResourceUpdated.fire({ contextName, resourceName });
          return;
        }

        const checker = new ContextPermissionsChecker(
          context.kubeConfig,
          contextName,
          result.permissionRequest(context.kubeConfig.getNamespace()),
        );
        watch.checker = checker;
        this.#permissionsCheckers.push(checker);
        checker.onPermissionResult(event => {
          if (!isCurrent()) return;
          this.onPermissionResult(event);
          if (event.permitted && isCurrent()) {
            this.createAndStartInformer(contextName, resourceName, context.kubeConfig, result);
          }
        });
        await checker.start();
      })
      .catch((error: unknown) => {
        if (isCurrent()) {
          this.forgetDiscoveredWatch(contextName, resourceName);
        }
        console.warn(`Unable to watch ${resourceName} on ${contextName}`, error);
      });

    if (previousWatch?.status === 'resource-not-found') {
      this.#onResourceUpdated.fire({ contextName, resourceName });
    }
  }

  private forgetDiscoveredWatch(contextName: string, resourceName: string): void {
    const watches = this.#reachableContexts.get(contextName)?.watches;
    const checker = watches?.get(resourceName)?.checker;
    if (checker) {
      checker.dispose();
      this.#permissionsCheckers = this.#permissionsCheckers.filter(other => other !== checker);
    }
    watches?.delete(resourceName);
  }

  protected createAndStartInformer(
    contextName: string,
    resource: string,
    kubeConfig: KubeConfigSingleContext,
    informerFactory = this.#resourceFactoryHandler.getResourceFactoryByResourceName(resource)?.informer,
  ): void {
    if (this.#informers.get(contextName, resource)) {
      return;
    }
    if (!informerFactory) return;
    const informer = informerFactory.createInformer(kubeConfig);
    this.#informers.set(contextName, resource, informer);
    informer.onCacheUpdated((e: CacheUpdatedEvent) => {
      this.#onResourceUpdated.fire({
        contextName: e.kubeconfig.getKubeConfig().currentContext,
        resourceName: e.resourceName,
      });
      if (e.countChanged) {
        this.#onResourceCountUpdated.fire({
          contextName: e.kubeconfig.getKubeConfig().currentContext,
          resourceName: e.resourceName,
        });
      }
      if (['endpointslices', 'routes', 'ingresses', 'pods'].includes(e.resourceName)) {
        this.#onEndpointsChange.fire();
      }
    });
    informer.onOffline((e: OfflineEvent) => {
      this.#onOfflineChange.fire();
      this.#objectCaches.removeForContext(e.kubeconfig.getKubeConfig().currentContext);
    });
    informer.onObjectDeleted((e: ObjectDeletedEvent) => {
      this.#onObjectDeleted.fire({
        contextName: e.kubeconfig.getKubeConfig().currentContext,
        resourceName: e.resourceName,
        name: e.name,
        namespace: e.namespace,
      });
    });
    const cache = informer.start();
    this.#objectCaches.set(contextName, resource, cache);
  }

  stopResourceInformer(contextName: string, resource: string): void {
    const informer = this.#informers.get(contextName, resource);
    if (informer) {
      informer.dispose();
      this.#informers.remove(contextName, resource);
      this.#objectCaches.remove(contextName, resource);
      this.#onResourceCountUpdated.fire({ contextName, resourceName: resource });
    }
  }

  subscribeToResource(contextName: string, resourceName: string, subscriptionId: string): void {
    const key = `${contextName}/${resourceName}`;
    this.cancelGraceTimer(key);

    let subs = this.#resourceSubscriptions.get(key);
    if (!subs) {
      subs = new Set<string>();
      this.#resourceSubscriptions.set(key, subs);
    }
    subs.add(subscriptionId);

    if (this.#informers.get(contextName, resourceName)) {
      return;
    }
    const kubeConfig = this.#grantedPermissions.get(contextName, resourceName);
    if (kubeConfig) {
      this.createAndStartInformer(contextName, resourceName, kubeConfig);
    } else {
      const context = this.#reachableContexts.get(contextName);
      if (context) this.discoverSubscribedResource(contextName, resourceName, context);
    }
  }

  unsubscribeFromResource(contextName: string, resourceName: string, subscriptionId: string): void {
    const key = `${contextName}/${resourceName}`;
    const subs = this.#resourceSubscriptions.get(key);
    if (subs) {
      subs.delete(subscriptionId);
      if (subs.size === 0) {
        this.#resourceSubscriptions.delete(key);
        const factory = this.#resourceFactoryHandler.getResourceFactoryByResourceName(resourceName);
        if (!factory?.eagerStart && this.#informers.get(contextName, resourceName)) {
          this.scheduleGraceTimer(contextName, resourceName);
        } else {
          this.forgetDiscoveredWatch(contextName, resourceName);
        }
      }
    }
  }

  private scheduleGraceTimer(contextName: string, resourceName: string): void {
    const key = `${contextName}/${resourceName}`;
    this.cancelGraceTimer(key);
    const timer = setTimeout(() => {
      this.#graceTimers.delete(key);
      this.forgetDiscoveredWatch(contextName, resourceName);
      this.stopResourceInformer(contextName, resourceName);
    }, LAZY_INFORMER_GRACE_PERIOD_MS);
    this.#graceTimers.set(key, timer);
  }

  private cancelGraceTimer(key: string): void {
    const timer = this.#graceTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.#graceTimers.delete(key);
    }
  }

  private clearGraceTimersForContext(contextName: string): void {
    for (const [key, timer] of this.#graceTimers.entries()) {
      if (key.startsWith(`${contextName}/`)) {
        clearTimeout(timer);
        this.#graceTimers.delete(key);
      }
    }
  }

  private clearResourceSubscriptionsForContext(contextName: string): void {
    for (const key of this.#resourceSubscriptions.keys()) {
      if (key.startsWith(`${contextName}/`)) {
        this.#resourceSubscriptions.delete(key);
      }
    }
  }

  // returns true if at least one informer for the context is 'offline'
  // meaning that it has lost connection with the cluster (after being connected)
  isContextOffline(contextName: string): boolean {
    const informers = this.#informers.getForContext(contextName);
    return informers.some(informer => informer.isOffline());
  }

  async deleteObject(kind: string, name: string, namespace?: string): Promise<void> {
    const result = await window.showInformationMessage(
      `Are you sure you want to delete ${kind} ${name}?`,
      'Yes',
      'Cancel',
    );
    if (result !== 'Yes') {
      return;
    }

    await this.deleteObjectInternal(undefined, kind, name, namespace, true);
  }

  async deleteObjectInternal(
    apiVersion: string | undefined,
    kind: string,
    name: string,
    namespace: string | undefined,
    notifyFailures: boolean,
  ): Promise<void> {
    // apiVersion is accepted by the public API but is not used while each managed resource kind has one handler.
    // Use it to disambiguate resources when CRD support is added.
    const context = this.currentContext;
    if (!context) {
      if (notifyFailures) {
        console.warn('delete object: no current context');
        return;
      }
      throw new Error('delete resource: no current context');
    }

    const handler = this.#resourceFactoryHandler.getResourceFactoryByKind(kind);
    if (!handler?.deleteObject) {
      if (notifyFailures) {
        console.error(`delete object: no handler for kind ${kind}`);
        return;
      }
      throw new Error(`delete resource: no handler for kind ${kind}`);
    }

    try {
      const result = await handler.deleteObject(context, name, namespace ?? context.getNamespace());
      if (notifyFailures) {
        this.handleResult(result, `deletion of ${kind} ${name}`);
      } else if (this.isV1Status(result) && this.isFailureStatus(result)) {
        throw new ApiResourceError(
          `deletion of ${kind} ${name}: ${result.message ?? result.reason ?? 'failed'}`,
          result.code,
          undefined,
        );
      }
      this.telemetryLogger.logUsage(`delete.${kind.toLowerCase()}`);
    } catch (error: unknown) {
      if (notifyFailures) {
        this.handleApiException(error, `deletion of ${kind} ${name}`);
        return;
      }
      if (error instanceof ApiException) {
        throw new ApiResourceError(error.message, error.code, error.headers['retry-after']);
      }
      throw error;
    }
  }

  async searchBySelector(kind: string, options: SelectorOptions, namespace?: string): Promise<KubernetesObject[]> {
    if (!this.currentContext) {
      console.warn('search by selector: no current context');
      return [];
    }

    const handler = this.#resourceFactoryHandler.getResourceFactoryByKind(kind);
    if (!handler?.searchBySelector) {
      console.error(`search by selector: no handler for kind ${kind}`);
      return [];
    }
    const ns = namespace ?? this.currentContext.getNamespace();
    return handler.searchBySelector(this.currentContext, options, ns);
  }

  async restartObject(kind: string, name: string, namespace: string): Promise<void> {
    if (!this.currentContext) {
      console.warn('restart object: no current context');
      return;
    }

    const handler = this.#resourceFactoryHandler.getResourceFactoryByKind(kind);
    if (!handler?.restartObject) {
      console.error(`restart object: no handler for kind ${kind}`);
      return;
    }
    const ns = namespace ?? this.currentContext.getNamespace();
    this.telemetryLogger.logUsage('restart.object', {
      kind: kind,
    });
    return handler.restartObject(this.currentContext, name, ns);
  }

  async scaleObject(kind: string, name: string, namespace: string, replicas: number): Promise<void> {
    if (!this.currentContext) {
      console.warn('scale object: no current context');
      return;
    }

    const handler = this.#resourceFactoryHandler.getResourceFactoryByKind(kind);
    if (!handler?.scaleObject) {
      console.error(`scale object: no handler for kind ${kind}`);
      return;
    }

    const ns = namespace ?? this.currentContext.getNamespace();

    try {
      await handler.scaleObject(this.currentContext, name, ns, replicas);
      this.telemetryLogger.logUsage('scale.object', {
        kind,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      await window.showErrorMessage(`Unable to scale ${kind.toLowerCase()} ${name}: ${message}`);
    }
  }

  private handleResult(result: KubernetesObject | V1Status, actionMsg: string): void {
    if (this.isV1Status(result) && this.isFailureStatus(result)) {
      this.handleStatus(result, actionMsg);
    }
    // Ignore if result is a KubernetesObject or a successful Status
  }

  private handleApiException(error: unknown, actionMsg: string): void {
    if (error instanceof ApiException) {
      const statusError = error as ApiException<string>;
      let status: unknown;
      try {
        status = JSON.parse(statusError.body);
      } catch {
        throw error;
      }
      if (this.isV1Status(status)) {
        this.telemetryLogger.logUsage('api.error', {
          code: status.code,
          reason: status.reason,
          status: status.status,
          kind: status.details?.kind ?? 'Unknown',
        });
        this.handleStatus(status, actionMsg);
      } else {
        throw error;
      }
    } else {
      throw error;
    }
  }

  private isConflict(error: unknown): boolean {
    return error instanceof ApiException && error.code === 409;
  }

  private collectPatchFailure(error: unknown, actionMsg: string, failures: unknown[], notifyFailures: boolean): void {
    failures.push(
      error instanceof ApiException
        ? new ApiResourceError(error.message, error.code, error.headers['retry-after'])
        : error,
    );
    if (!notifyFailures) {
      return;
    }
    try {
      this.handleApiException(error, actionMsg);
    } catch {
      // The failure is already collected; continue patching the remaining documents.
    }
  }

  // The API returns a Status object as the result of a successful operation for some kinds
  // (Ingress, ConfigMap, Deployment, etc.), while others return the object itself.
  // Only a Status not explicitly marked as successful is an error.
  private isFailureStatus(status: V1Status): boolean {
    return status.status !== 'Success';
  }

  private isV1Status(status: unknown): status is V1Status {
    return (
      !!status &&
      typeof status === 'object' &&
      'kind' in status &&
      typeof status.kind === 'string' &&
      status.kind === 'Status'
    );
  }

  protected handleStatus(status: V1Status, actionMsg: string): void {
    window.showNotification({
      title: actionMsg,
      body: status.message,
      type: 'error',
      highlight: true,
    });
  }

  async deleteObjects(objects: { kind: string; name: string; namespace?: string }[]): Promise<void> {
    const message = this.getTextualObjectsList(objects);
    const result = await window.showInformationMessage(`Are you sure you want to delete ${message}?`, 'Yes', 'Cancel');
    if (result !== 'Yes') {
      return;
    }
    for (const object of objects) {
      try {
        await this.deleteObjectInternal(undefined, object.kind, object.name, object.namespace, true);
      } catch {
        // do nothing here:
        // - we don't want to stop the deletion of other objects
        // - the error is already handled by deleteObjectInternal
      }
    }
  }

  protected getTextualObjectsList(objects: { kind: string; name: string; namespace?: string }[]): string {
    const objectsToDelete = objects.reduce(
      (prev, curr) => {
        if (prev[curr.kind]) {
          prev[curr.kind]++;
        } else {
          prev[curr.kind] = 1;
        }
        return prev;
      },
      {} as Record<string, number>,
    );
    return Object.entries(objectsToDelete)
      .map(([kind, count]) => `${count} ${this.getPluralized(count, kind)}`)
      .join(', ');
  }

  protected getPluralized(count: number, kind: string): string {
    // this may be provided by the resource factory in the future
    // https://github.com/podman-desktop/extension-kubernetes-dashboard/issues/128
    if (count === 1) {
      return kind;
    }
    if (kind.endsWith('s')) {
      return kind + 'es';
    }
    return kind + 's';
  }

  async setCurrentNamespace(namespace: string): Promise<void> {
    // Update state with a copy of the kubeConfig with only the current namespace changed
    const newConfig = new KubeConfig();
    newConfig.loadFromOptions({
      contexts: this.#currentKubeConfig.contexts.map(ctx =>
        ctx.name !== this.#currentKubeConfig.currentContext
          ? ctx
          : {
              name: ctx.name,
              cluster: ctx.cluster,
              namespace: namespace,
              user: ctx.user,
            },
      ),
      clusters: this.#currentKubeConfig.clusters,
      users: this.#currentKubeConfig.users,
      currentContext: this.#currentKubeConfig.currentContext,
    });
    this.telemetryLogger.logUsage('set.namespace');
    await this.update(newConfig);
  }

  async waitForObjectDeletion(
    resourceName: string,
    name: string,
    namespace: string,
    timeout: number = 60000,
  ): Promise<boolean> {
    if (!this.currentContext) {
      console.warn('wait deletion: no current context');
      return false;
    }

    let disposable: IDisposable | undefined = undefined;
    let timeoutId: NodeJS.Timeout | undefined = undefined;

    const dispose = (): void => {
      disposable?.dispose();
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
    };

    const handler = this.#resourceFactoryHandler.getResourceFactoryByResourceName(resourceName);
    if (!handler?.readObject) {
      console.error(`wait deletion: no handler for resource ${resourceName}`);
      return false;
    }
    const reader = handler.readObject;

    return new Promise((resolve, reject) => {
      if (!this.currentContext) {
        console.warn('wait deletion: no current context');
        dispose();
        resolve(false);
        return;
      }

      // return false after Timeout
      timeoutId = setTimeout(() => {
        dispose();
        resolve(false);
      }, timeout);
      // return true when the object is deleted
      disposable = this.onObjectDeleted(event => {
        if (event.resourceName === resourceName && event.name === name && event.namespace === namespace) {
          dispose();
          resolve(true);
        }
      });
      // return true if the object already does not exist
      reader(this.currentContext, name, namespace).catch((e: unknown) => {
        const error = e ?? {};
        if (error instanceof ApiException && error.code === 404) {
          dispose();
          resolve(true);
          return;
        }
        dispose();
        reject(e);
      });
    });
  }

  searchByTargetRef(kind: string, targetRef: TargetRef): KubernetesObject[] {
    if (!this.currentContext) {
      console.warn('search by target ref: no current context');
      return [];
    }

    const handler = this.#resourceFactoryHandler.getResourceFactoryByKind(kind);
    if (!handler?.searchByTargetRef) {
      console.error(`search by target ref: no handler for kind ${kind}`);
      return [];
    }

    return handler.searchByTargetRef(this.currentContext, targetRef);
  }

  getEndpoints(contextName: string, targetKind: 'Pod', targetName: string, targetNamespace: string): Endpoint[] {
    const results: Endpoint[] = [];
    const endpoints = this.searchByTargetRef('EndpointSlice', {
      kind: targetKind,
      name: targetName,
      namespace: targetNamespace,
    });
    const services = endpoints
      .map(endpoint => endpoint.metadata?.ownerReferences?.find(owner => owner.controller && owner.kind === 'Service'))
      .filter(service => service !== undefined);
    for (const service of services) {
      const routes = this.searchByTargetRef('Route', {
        kind: 'Service',
        name: service.name,
        namespace: targetNamespace,
      });
      results.push(
        ...routes.map((route: V1Route) => ({
          contextName,
          targetKind,
          targetName,
          targetNamespace,
          inputKind: 'Route' as const,
          inputName: route.metadata?.name ?? '',
          url: route.spec?.tls ? `https://${route.spec?.host}` : `http://${route.spec?.host}`,
        })),
      );
      const ingresses = this.searchByTargetRef('Ingress', {
        kind: 'Service',
        name: service.name,
        namespace: targetNamespace,
      });
      results.push(
        ...ingresses
          .map((ingress: V1Ingress) => ({
            contextName,
            targetKind,
            targetName,
            targetNamespace,
            inputKind: 'Ingress' as const,
            inputName: ingress.metadata?.name ?? '',
            url: this.findIngressUrlForService(ingress, service.name),
          }))
          .filter(result => result.url !== ''),
      );
    }
    return results;
  }

  // find the url for a service in an ingress
  // should be computed in ingress resource factory instead?
  findIngressUrlForService(ingress: V1Ingress, serviceName: string): string {
    const rule = ingress.spec?.rules?.find(rule =>
      rule.http?.paths?.some(path => path.backend?.service?.name === serviceName),
    );
    if (rule) {
      const host = rule.host ?? '';
      const path = rule.http?.paths?.find(path => path.backend?.service?.name === serviceName)?.path ?? '';
      const protocol = ingress.spec?.tls ? 'https' : 'http';
      return `${protocol}://${host}${path}`;
    }
    // default backend: not exposed
    // TODO what do we want to return in this case?
    return '';
  }

  async applyResources(yamlDocuments: string, options?: ApplyResourcesOptions): Promise<void> {
    await this.patchResourcesInternal(yamlDocuments, options, true);
  }

  async createResources(
    contextName: string,
    namespace: string | undefined,
    yamlDocuments: string,
  ): Promise<CreatedResource[]> {
    if (namespace !== undefined) {
      this.kubernetesApiValidator.validateNamespace(namespace);
    }
    const config = this.#dispatcher.getKubeConfigSingleContext(contextName).getKubeConfig();
    const client = config.makeApiClient(ResourceObjectApi);
    const documents: unknown[] = jsYaml.loadAll(this.convertYamlFrom11to12(yamlDocuments));
    const manifests = documents.filter(document => (document ?? undefined) !== undefined) as KubernetesObject[];
    if (manifests.length === 0) {
      throw new Error('No Kubernetes resource manifests provided');
    }
    const createdResources: CreatedResource[] = [];

    for (const manifest of manifests) {
      const { apiVersion, kind, metadata } = manifest;
      let resourceNamespace = namespace;
      try {
        if (typeof apiVersion !== 'string' || !apiVersion || typeof kind !== 'string' || !kind) {
          throw new Error('Each resource must specify apiVersion and kind');
        }
        this.kubernetesApiValidator.validateApiVersion(apiVersion);
        const resource = await client.findResource(apiVersion, kind);
        resourceNamespace = resolveCreateNamespace(resource, namespace);
        const spec: KubernetesObject = { ...manifest, metadata: { ...metadata, namespace: resourceNamespace } };
        const path = client.collectionPath(apiVersion, resource.name, resourceNamespace);
        const created = await client.createDocument(path, spec);
        const status: unknown = created;
        if (this.isV1Status(status) && this.isFailureStatus(status)) {
          throw new ApiResourceError(status.message ?? status.reason ?? 'Creation failed', status.code, undefined);
        }
        const { name, namespace: createdNamespace, uid } = created.metadata ?? {};
        if (typeof name !== 'string' || typeof uid !== 'string') {
          throw new Error('Kubernetes did not return a resource name and UID');
        }
        createdResources.push({
          contextName,
          apiVersion,
          kind,
          name,
          uid,
          namespace: typeof createdNamespace === 'string' ? createdNamespace : resourceNamespace,
        });
      } catch (error: unknown) {
        throw new CreateResourcesError(
          contextName,
          {
            apiVersion: stringOrUndefined(apiVersion),
            kind: stringOrUndefined(kind),
            namespace: resourceNamespace,
            name: stringOrUndefined(metadata?.name),
            generateName: stringOrUndefined(metadata?.generateName),
          },
          createdResources,
          normalizeApiError(error),
        );
      }
    }
    return createdResources;
  }

  async patchResources(yamlDocuments: string, options?: ApplyResourcesOptions): Promise<void> {
    await this.patchResourcesInternal(yamlDocuments, options, false);
  }

  private async patchResourcesInternal(
    yamlDocuments: string,
    options: ApplyResourcesOptions | undefined,
    notifyFailures: boolean,
  ): Promise<void> {
    const client = this.currentContext?.getKubeConfig().makeApiClient(KubernetesObjectApi);
    if (!client) {
      throw new Error('apply resources: unable to get client for current context');
    }
    const manifests = loadAllYaml(this.convertYamlFrom11to12(yamlDocuments)).filter(manifest => !!manifest);
    const failures: unknown[] = [];
    for (const manifest of manifests) {
      const factory = this.#resourceFactoryHandler.getResourceFactoryByKind(manifest.kind ?? '');
      const isCustomResource = factory?.isCustomResource ?? false;
      const patchOptions = resolveResourcePatchOptions(isCustomResource, options);

      manifest.metadata ??= {};
      manifest.metadata.namespace ??= this.currentContext?.getNamespace() ?? DEFAULT_NAMESPACE;
      if (patchOptions.addLastAppliedAnnotation) {
        // last-applied-configuration is a client-side apply artifact,
        // server-side apply tracks ownership in metadata.managedFields instead
        manifest.metadata.annotations ??= {};
        manifest.metadata.annotations['kubectl.kubernetes.io/last-applied-configuration'] = JSON.stringify(manifest);
      }
      try {
        const result = await client.patch(
          manifest,
          undefined, // pretty
          undefined, // dryRun
          patchOptions.fieldManager,
          patchOptions.force,
          patchOptions.strategy,
        );
        const actionMsg = `patch of ${manifest.kind} ${manifest.metadata?.name}`;
        if (this.isV1Status(result) && this.isFailureStatus(result)) {
          failures.push(
            new ApiResourceError(
              `${actionMsg}: ${result.message ?? result.reason ?? 'failed'}`,
              result.code,
              undefined,
            ),
          );
        }
        if (notifyFailures) {
          this.handleResult(result, actionMsg);
        }
      } catch (error: unknown) {
        this.collectPatchFailure(
          error,
          `patch of ${manifest.kind} ${manifest.metadata?.name}`,
          failures,
          notifyFailures,
        );
      }
    }
    const telemetryOptions: Record<string, unknown> = {
      manifestsSize: manifests?.length,
      kinds: manifests?.map(manifest => manifest.kind).join(','),
    };
    this.telemetryLogger.logUsage('apply.resources', telemetryOptions);
    if (failures.length > 0) {
      throw new AggregateError(failures, `${failures.length} resource patch(es) failed`);
    }
  }

  async patchSubresource(
    apiVersion: string,
    resource: string,
    name: string,
    subresource: string,
    body: object,
    namespace?: string,
  ): Promise<void> {
    this.kubernetesApiValidator.validateGroupVersion(apiVersion);
    const apiVersionParts = apiVersion.split('/');
    if (apiVersionParts.length > 2) {
      throw new Error(`patch subresource: invalid apiVersion ${JSON.stringify(apiVersion)}`);
    }
    for (const segment of [...apiVersionParts, resource, name, subresource]) {
      this.kubernetesApiValidator.validateSubresourcePathSegment(segment);
    }
    if (namespace !== undefined) {
      this.kubernetesApiValidator.validateSubresourcePathSegment(namespace);
    }

    const kubeConfig = this.currentContext?.getKubeConfig();
    if (!kubeConfig) {
      throw new Error('patch subresource: no current context');
    }

    const cluster = kubeConfig.getCurrentCluster();
    if (!cluster) {
      throw new Error('patch subresource: no current cluster');
    }

    const apiRoot = apiVersionParts.length === 1 ? 'api' : 'apis';
    const pathParts = [apiRoot, ...apiVersionParts];
    if (namespace !== undefined) {
      pathParts.push('namespaces', namespace);
    }
    pathParts.push(resource, name, subresource);
    const path = `/${pathParts.map(segment => encodeURIComponent(segment)).join('/')}`;
    const serverUrl = new URL(cluster.server);
    let serverPath = serverUrl.pathname;
    while (serverPath.endsWith('/')) {
      serverPath = serverPath.slice(0, -1);
    }
    serverUrl.pathname = serverPath + path;
    const jsonBody = JSON.stringify(body);

    const opts: https.RequestOptions = {
      method: 'PATCH',
      timeout: ContextsManager.DEFAULT_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/merge-patch+json',
        'Content-Length': Buffer.byteLength(jsonBody),
      },
    };
    await kubeConfig.applyToHTTPSOptions(opts);

    const doRequest = serverUrl.protocol === 'https:' ? https.request : httpRequest;

    await new Promise<void>((resolve, reject) => {
      const req = doRequest(serverUrl, opts, res => {
        let responseBody = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          responseBody += chunk;
        });
        res.on('error', reject);
        res.on('end', () => {
          const statusCode = res.statusCode ?? 0;
          if (statusCode >= 200 && statusCode < 300) {
            resolve();
          } else {
            const responseDetail = responseBody ? `: ${responseBody}` : '';
            reject(
              new ApiResourceError(
                `patch subresource failed: ${statusCode}${responseDetail}`,
                res.statusCode,
                res.headers['retry-after'],
              ),
            );
          }
        });
      });
      req.on('timeout', () => {
        req.destroy(new Error('patch subresource: request timed out'));
      });
      req.on('error', reject);
      req.write(jsonBody);
      req.end();
    });

    this.telemetryLogger.logUsage('patch.subresource', { resource, subresource });
  }

  async applyYaml(yamlDocuments: string): Promise<{ kind?: string }[]> {
    const client = this.currentContext?.getKubeConfig().makeApiClient(KubernetesObjectApi);
    const defaultNamespace = this.currentContext?.getNamespace() ?? DEFAULT_NAMESPACE;
    if (!client) {
      throw new Error('apply yaml: unable to get client for current context');
    }
    const manifests = loadAllYaml(this.convertYamlFrom11to12(yamlDocuments)).filter(manifest => !!manifest);
    if (manifests.filter(s => s?.kind).length === 0) {
      throw new Error('No valid Kubernetes resources found');
    }

    const applied: { kind?: string }[] = [];
    const existing: KubernetesObject[] = [];
    for (const manifest of manifests) {
      manifest.metadata ??= {};
      manifest.metadata.annotations ??= {};
      delete manifest.metadata.annotations['kubectl.kubernetes.io/last-applied-configuration'];
      manifest.metadata.annotations['kubectl.kubernetes.io/last-applied-configuration'] = JSON.stringify(manifest);
      manifest.metadata.namespace ??= defaultNamespace;

      delete manifest.metadata.resourceVersion;
      delete manifest.metadata.uid;
      delete manifest.metadata.selfLink;
      delete manifest.metadata.creationTimestamp;
      delete manifest.metadata.managedFields;
      delete (manifest as Record<string, unknown>).status;

      try {
        const result = await client.create(manifest);
        this.handleResult(result, `create of ${manifest.kind} ${manifest.metadata?.name}`);
        if (!this.isV1Status(result)) {
          applied.push({ kind: manifest.kind });
        }
      } catch (e: unknown) {
        // HTTP 409 Conflict means the resource already exists and will be patched by applyResources.
        // https://kubernetes.io/docs/reference/using-api/api-concepts/#conflicts
        if (this.isConflict(e)) {
          existing.push(manifest);
          continue;
        }
        this.handleApiException(e, `create of ${manifest.kind} ${manifest.metadata?.name}`);
      }
    }

    for (const manifest of existing) {
      try {
        const result = await client.patch(
          manifest,
          undefined, // pretty
          undefined, // dryRun
          DEFAULT_FIELD_MANAGER,
          undefined, // force
          PatchStrategy.StrategicMergePatch,
        );
        this.handleResult(result, `patch of ${manifest.kind} ${manifest.metadata?.name}`);
        if (!this.isV1Status(result)) {
          applied.push({ kind: manifest.kind });
        }
      } catch (e: unknown) {
        this.handleApiException(e, `patch of ${manifest.kind} ${manifest.metadata?.name}`);
      }
    }

    const telemetryOptions: Record<string, unknown> = {
      manifestsSize: manifests?.length,
      kinds: manifests?.map(manifest => manifest.kind).join(','),
    };
    this.telemetryLogger.logUsage('apply.yaml', telemetryOptions);

    return applied;
  }

  convertYamlFrom11to12(yamlDocuments: string): string {
    const parsedManifests = parseAllDocuments(yamlDocuments, { customTags: this.getTags });
    return parsedManifests.map(parsedManifest => stringify(parsedManifest)).join('\n');
  }

  getTags(tags: Tags): Tags {
    for (const tag of tags) {
      if (typeof tag === 'object' && 'tag' in tag) {
        if (tag.tag === 'tag:yaml.org,2002:int') {
          const newTag = { ...tag };
          newTag.test = /^(0[0-7][0-7][0-7])$/;
          newTag.resolve = (str: string): number => parseInt(str, 8);
          tags.unshift(newTag);
          break;
        }
      }
    }
    return tags;
  }

  getContextsNames(): string[] {
    return this.#currentKubeConfig.contexts.map(ctx => ctx.name);
  }

  async setCurrentContext(contextName: string): Promise<void> {
    this.#currentKubeConfig.currentContext = contextName;
    const jsonString = this.#currentKubeConfig.exportConfig();
    const yamlString = jsYaml.dump(JSON.parse(jsonString));
    const kubeconfigUri = kubernetes.getKubeconfig();
    await writeFile(kubeconfigUri.path, yamlString);
  }

  async getApiVersions(): Promise<ApiGroupList> {
    return this.getApiVersionsForKubeConfig(this.getCurrentKubeConfig());
  }

  private async getApiVersionsForKubeConfig(kubeConfig: KubeConfig): Promise<ApiGroupList> {
    const result = await kubeConfig.makeApiClient(ApisApi).getAPIVersions();
    return {
      groups: result.groups,
    };
  }

  static readonly DEFAULT_TIMEOUT_MS = 10_000;

  async getApiResources(groupVersion: string, options?: { timeoutMs?: number }): Promise<ApiResourceList> {
    return this.getApiResourcesForKubeConfig(this.getCurrentKubeConfig(), groupVersion, options);
  }

  private async getApiResourcesForKubeConfig(
    kubeConfig: KubeConfig,
    groupVersion: string,
    options?: { timeoutMs?: number },
  ): Promise<ApiResourceList> {
    this.kubernetesApiValidator.validateGroupVersion(groupVersion);
    const cluster = kubeConfig.getCurrentCluster();
    if (!cluster) {
      throw new Error('no current cluster');
    }
    const apiPath = groupVersion === 'v1' ? '/api/v1' : `/apis/${groupVersion}`;
    const url = new URL(cluster.server + apiPath);
    const timeoutMs = options?.timeoutMs ?? ContextsManager.DEFAULT_TIMEOUT_MS;
    const opts: https.RequestOptions = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'GET',
      headers: { Accept: 'application/json' },
      timeout: timeoutMs,
    };
    await kubeConfig.applyToHTTPSOptions(opts);

    return new Promise<ApiResourceList>((resolve, reject) => {
      const req = https.request(url, opts, res => {
        let data = '';
        res.on('data', chunk => {
          data += chunk;
        });
        res.on('error', reject);
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(data) as ApiResourceList);
            } catch (err: unknown) {
              reject(new Error(`Failed to parse API resources response for ${groupVersion}: ${String(err)}`));
            }
          } else {
            reject(
              new ApiResourceError(
                `Failed to get API resources for ${groupVersion}: ${res.statusCode} ${res.statusMessage}`,
                res.statusCode,
                res.headers['retry-after'] as string | undefined,
              ),
            );
          }
        });
      });
      req.on('timeout', () => {
        req.destroy(new Error(`Timed out getting API resources for ${groupVersion}`));
      });
      req.on('error', reject);
      req.end();
    });
  }

  private getCurrentKubeConfig(): KubeConfig {
    if (!this.currentContext) {
      throw new Error('no current Kubernetes context');
    }
    return this.currentContext.getKubeConfig();
  }
}
