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

import type {
  Cluster,
  CoreV1Event,
  KubernetesObject,
  KubernetesObjectApi,
  ObjectCache,
  V1Status,
} from '@kubernetes/client-node';
import { ApiException, KubeConfig, PatchStrategy } from '@kubernetes/client-node';
import { EventEmitter } from 'node:events';
import https from 'node:https';

import { type Uri, Disposable, type TelemetryLogger } from '@podman-desktop/api';
import { afterEach, assert, beforeEach, describe, expect, test, vi } from 'vitest';
import { kubernetes, window } from '@podman-desktop/api';

import type { ContextHealthState } from './context-health-checker.js';
import { ContextHealthChecker } from './context-health-checker.js';
import {
  ContextPermissionsChecker,
  type ContextPermissionResult,
  type ContextPermissionsRequest,
  type ContextResourcePermission,
} from './context-permissions-checker.js';
import { ApiResourceError, ContextsManager } from './contexts-manager.js';
import { KubernetesApiValidator } from './kubernetes-api-validator.js';
import { UpdateResourceDispatcher } from '/@/dispatcher/update-resource-dispatcher';
import { CustomResourceFactory } from '/@/resources/custom-resource-factory.js';
import { KubeConfigSingleContext } from '/@/types/kubeconfig-single-context.js';
import type { ResourceFactory } from '/@/resources/resource-factory.js';
import { ResourceFactoryBase } from '/@/resources/resource-factory.js';
import type { CacheUpdatedEvent, ObjectDeletedEvent, ResourceInformer } from '/@/types/resource-informer.js';
import { vol } from 'memfs';
import type { ConnectOptions } from '@podman-desktop/kubernetes-dashboard-extension-api';
import type { IncomingMessage, ClientRequest } from 'node:http';

const resource4DeleteObjectMock = vi.fn();
const resource4SearchBySelectorMock = vi.fn();
const resource4RestartObjectMock = vi.fn();
const resource4ScaleObjectMock = vi.fn();

const resource5ReadObjectMock = vi.fn();

const createdResource1InformerMock = {
  onCacheUpdated: vi.fn(),
  onOffline: vi.fn(),
  onObjectDeleted: vi.fn(),
  start: vi.fn(),
  dispose: vi.fn(),
} as unknown as ResourceInformer<KubernetesObject>;

const createdResource1bInformerMock = {
  onCacheUpdated: vi.fn(),
  onOffline: vi.fn(),
  onObjectDeleted: vi.fn(),
  start: vi.fn(),
  dispose: vi.fn(),
} as unknown as ResourceInformer<KubernetesObject>;

const createdEventInformerMock = {
  onCacheUpdated: vi.fn(),
  onOffline: vi.fn(),
  onObjectDeleted: vi.fn(),
  start: vi.fn(),
  dispose: vi.fn(),
} as unknown as ResourceInformer<CoreV1Event>;

const telemetryLoggerMock = {
  logUsage: vi.fn(),
} as unknown as TelemetryLogger;

class TestContextsManager extends ContextsManager {
  constructor() {
    super();
    this.telemetryLogger = telemetryLoggerMock;
    this.kubernetesApiValidator = new KubernetesApiValidator();
  }
  override getResourceFactories(): ResourceFactory[] {
    return [
      new ResourceFactoryBase({
        kind: 'Resource1',
        resource: 'resource1',
      })
        .setEagerStart()
        .setPermissions({
          isNamespaced: true,
          permissionsRequests: [
            {
              group: '*',
              resource: '*',
              verb: 'watch',
            },
          ],
        })
        .setInformer({
          createInformer: (_kubeconfig: KubeConfigSingleContext): ResourceInformer<KubernetesObject> => {
            return createdResource1InformerMock;
          },
        })
        .setIsActive((resource: KubernetesObject): boolean => {
          return 'activeField' in resource && resource.activeField === true;
        }),
      new ResourceFactoryBase({
        kind: 'Resource1b',
        resource: 'resource1b',
      })
        .setEagerStart()
        .setPermissions({
          isNamespaced: true,
          permissionsRequests: [
            {
              group: '*',
              resource: '*',
              verb: 'watch',
            },
          ],
        })
        .setInformer({
          createInformer: (_kubeconfig: KubeConfigSingleContext): ResourceInformer<KubernetesObject> => {
            return createdResource1bInformerMock;
          },
        })
        .setIsActive((resource: KubernetesObject): boolean => {
          return 'activeField' in resource && resource.activeField === true;
        }),
      new ResourceFactoryBase({
        kind: 'Resource2',
        resource: 'resource2',
      }).setPermissions({
        isNamespaced: true,
        permissionsRequests: [
          {
            group: '*',
            resource: '*',
            verb: 'watch',
          },
        ],
      }),
      new ResourceFactoryBase({
        kind: 'Resource3',
        resource: 'resource3',
      }).setPermissions({
        isNamespaced: false,
        permissionsRequests: [
          {
            group: '*',
            resource: '*',
            verb: 'watch',
          },
        ],
      }),
      new ResourceFactoryBase({
        kind: 'NonDeletable',
        resource: 'nonDeletable',
      }).setPermissions({
        isNamespaced: true,
        permissionsRequests: [
          {
            group: '*',
            resource: '*',
            verb: 'watch',
          },
        ],
      }),
      new ResourceFactoryBase({
        kind: 'NonSearchable',
        resource: 'nonSearchable',
      }).setPermissions({
        isNamespaced: true,
        permissionsRequests: [
          {
            group: '*',
            resource: '*',
            verb: 'watch',
          },
        ],
      }),
      new ResourceFactoryBase({
        kind: 'Resource4',
        resource: 'resource4',
      })
        .setPermissions({
          isNamespaced: true,
          permissionsRequests: [
            {
              group: '*',
              resource: '*',
              verb: 'watch',
            },
          ],
        })
        .setDeleteObject(resource4DeleteObjectMock)
        .setSearchBySelector(resource4SearchBySelectorMock)
        .setRestartObject(resource4RestartObjectMock)
        .setScaleObject(resource4ScaleObjectMock),
      new ResourceFactoryBase({
        kind: 'Resource5',
        resource: 'resource5',
      })
        .setPermissions({
          isNamespaced: true,
          permissionsRequests: [
            {
              group: '*',
              resource: '*',
              verb: 'watch',
            },
          ],
        })
        .setReadObject(resource5ReadObjectMock),
      new ResourceFactoryBase({
        kind: 'CustomResource1',
        resource: 'customresource1',
      })
        .setIsCustomResource()
        .setPermissions({
          isNamespaced: true,
          permissionsRequests: [
            {
              group: '*',
              resource: '*',
              verb: 'watch',
            },
          ],
        }),
      new ResourceFactoryBase({
        kind: 'Event',
        resource: 'events',
      })
        .setEagerStart()
        .setPermissions({
          isNamespaced: true,
          permissionsRequests: [
            {
              group: '*',
              resource: '*',
              verb: 'watch',
            },
          ],
        })
        .setInformer({
          createInformer: (_kubeconfig: KubeConfigSingleContext): ResourceInformer<CoreV1Event> => {
            return createdEventInformerMock;
          },
        }),
    ];
  }

  public override async startMonitoring(
    config: KubeConfigSingleContext,
    contextName: string,
    options?: ConnectOptions,
  ): Promise<void> {
    return super.startMonitoring(config, contextName, options);
  }

  public override stopMonitoring(contextName: string): void {
    return super.stopMonitoring(contextName);
  }

  public override handleStatus(status: V1Status, actionMsg: string): void {
    return super.handleStatus(status, actionMsg);
  }

  public override getTextualObjectsList(objects: { kind: string; name: string; namespace?: string }[]): string {
    return super.getTextualObjectsList(objects);
  }

  public override getPluralized(count: number, kind: string): string {
    return super.getPluralized(count, kind);
  }
}

const context1 = {
  name: 'context1',
  cluster: 'cluster1',
  user: 'user1',
  namespace: 'ns1',
};

const kcWithContext1asDefault = {
  contexts: [context1],
  clusters: [
    {
      name: 'cluster1',
    },
  ],
  users: [
    {
      name: 'user1',
    },
  ],
  currentContext: 'context1',
};

const context2 = {
  name: 'context2',
  cluster: 'cluster2',
  user: 'user2',
  namespace: 'ns2',
};
const kcWithContext2asDefault = {
  contexts: [context2],
  clusters: [
    {
      name: 'cluster2',
    },
  ],
  users: [
    {
      name: 'user2',
    },
  ],
  currentContext: 'context2',
};

const kcWithNoCurrentContext = {
  contexts: [context1],
  clusters: [
    {
      name: 'cluster1',
    },
  ],
  users: [
    {
      name: 'user1',
    },
  ],
};

vi.mock(import('node:fs/promises'));
vi.mock(import('node:fs'));
vi.mock(import('node:https'));
vi.mock(import('node:http'));
vi.mock(import('./context-health-checker.js'));
vi.mock(import('./context-permissions-checker.js'));

let kcWith2contexts: KubeConfig;

const originalConsoleWarn = console.warn;
const originalConsoleError = console.error;

beforeEach(() => {
  vol.reset();
  vi.resetAllMocks();
  kcWith2contexts = {
    contexts: [
      {
        name: 'context1',
        cluster: 'cluster1',
        user: 'user1',
        namespace: 'ns1',
      },
      {
        name: 'context2',
        cluster: 'cluster2',
        user: 'user2',
        namespace: 'ns2',
      },
    ],
    clusters: [
      {
        name: 'cluster1',
      } as Cluster,
      {
        name: 'cluster2',
      } as Cluster,
    ],
    users: [
      {
        name: 'user1',
      },
      {
        name: 'user2',
      },
    ],
    currentContext: 'context1',
  } as unknown as KubeConfig;

  vi.mocked(ContextHealthChecker).mockClear();
  vi.mocked(ContextPermissionsChecker).mockClear();

  console.warn = vi.fn();
  console.error = vi.fn();
});

afterEach(() => {
  console.warn = originalConsoleWarn;
  console.error = originalConsoleError;
});

describe('HealthChecker is built and start is called for each context the first time', async () => {
  let kc: KubeConfig;
  let manager: TestContextsManager;

  beforeEach(async () => {
    kc = new KubeConfig();
    kc.loadFromOptions(kcWith2contexts);
    ContextHealthChecker.prototype.onStateChange = vi.fn();
    ContextHealthChecker.prototype.onReachable = vi.fn();
    ContextPermissionsChecker.prototype.onPermissionResult = vi.fn();
    manager = new TestContextsManager();
  });

  test('when context is not reachable', async () => {
    await manager.update(kc);
    expect(ContextHealthChecker).toHaveBeenCalledTimes(1); // current context only
    const kc1 = new KubeConfig();
    kc1.loadFromOptions(kcWithContext1asDefault);
    expect(ContextHealthChecker).toHaveBeenCalledWith(new KubeConfigSingleContext(kc1, context1));
    const kc2 = new KubeConfig();
    kc2.loadFromOptions(kcWithContext2asDefault);
    expect(ContextHealthChecker).toHaveBeenCalledWith(new KubeConfigSingleContext(kc2, context2));
    expect(ContextHealthChecker.prototype.start).toHaveBeenCalledTimes(1);

    expect(ContextHealthChecker.prototype.dispose).not.toHaveBeenCalled();

    expect(ContextPermissionsChecker).not.toHaveBeenCalled();
  });

  test('when context is reachable, persmissions checkers are created and started', async () => {
    const kcSingle1 = new KubeConfigSingleContext(kc, context1);
    const kcSingle2 = new KubeConfigSingleContext(kc, context2);
    let call = 0;
    vi.mocked(ContextHealthChecker.prototype.onReachable).mockImplementation(f => {
      call++;
      f({
        kubeConfig: call === 1 ? kcSingle1 : kcSingle2,
        contextName: call === 1 ? 'context1' : 'context2',
        checking: false,
        reachable: true,
      });
      return Disposable.create(() => {});
    });
    await manager.update(kc);

    // Once for namespaced resources, once for non-namespaced resources (on current context only)
    expect(ContextPermissionsChecker).toHaveBeenCalledTimes(2);
    expect(ContextPermissionsChecker).toHaveBeenCalledWith(kcSingle1, 'context1', expect.anything());

    expect(ContextPermissionsChecker.prototype.start).toHaveBeenCalledTimes(2);
  });

  test('getContextsNames returns the correct contexts names', async () => {
    await manager.update(kc);
    const contextsNames = manager.getContextsNames();
    expect(contextsNames).toEqual(['context1', 'context2']);
  });
});

describe('HealthChecker pass and PermissionsChecker resturns a value', async () => {
  let kc: KubeConfig;
  let manager: TestContextsManager;

  beforeEach(async () => {
    kc = new KubeConfig();
    kc.loadFromOptions(kcWith2contexts);
    ContextHealthChecker.prototype.onReachable = vi.fn();
    ContextHealthChecker.prototype.onStateChange = vi.fn();
    ContextPermissionsChecker.prototype.onPermissionResult = vi.fn();
    manager = new TestContextsManager();
  });

  afterEach(() => {
    vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockRestore();
  });

  test('permissions are correctly dispatched', async () => {
    const kcSingle1 = new KubeConfigSingleContext(kc, context1);
    let permissionCall = 0;
    vi.mocked(ContextHealthChecker.prototype.onReachable).mockImplementation(f => {
      f({
        kubeConfig: kcSingle1,
        contextName: 'context1',
        checking: false,
        reachable: true,
      });
      return Disposable.create(() => {});
    });
    vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mockImplementation(f => {
      permissionCall++;
      switch (permissionCall) {
        case 1:
        case 2:
          f({
            kubeConfig: kcSingle1,
            resources: ['resource1', 'resource2'],
            permitted: true,
            attrs: {},
          });
          break;
        case 3:
        case 4:
          f({
            kubeConfig: kcSingle1,
            resources: ['resource3'],
            permitted: true,
            attrs: {},
          });
          break;
      }
      return Disposable.create(() => {});
    });
    const permissions1: ContextResourcePermission[] = [
      {
        contextName: 'context1',
        resourceName: 'resource1',
        attrs: {},
        permitted: true,
      },
      {
        contextName: 'context1',
        resourceName: 'resource2',
        attrs: {},
        permitted: true,
      },
    ];
    const permissions2: ContextResourcePermission[] = [
      {
        contextName: 'context1',
        resourceName: 'resource3',
        attrs: {},
        permitted: true,
      },
    ];
    let getPermissionsCall = 0;
    vi.mocked(ContextPermissionsChecker.prototype.getPermissions).mockImplementation(() => {
      getPermissionsCall++;
      switch (getPermissionsCall) {
        case 1:
          return permissions1;
        case 2:
          return permissions2;
      }
      return [];
    });
    await manager.update(kc);
    const permissions = manager.getPermissions();
    expect(permissions).toEqual([...permissions1, ...permissions2]);
  });

  test('informer is started for each resource', async () => {
    const kcSingle1 = new KubeConfigSingleContext(kc, context1);
    const kcSingle2 = new KubeConfigSingleContext(kc, context2);
    let call = 0;
    let permissionCall = 0;
    vi.mocked(ContextHealthChecker.prototype.onReachable).mockImplementation(f => {
      call++;
      f({
        kubeConfig: call === 1 ? kcSingle1 : kcSingle2,
        contextName: call === 1 ? 'context1' : 'context2',
        checking: false,
        reachable: true,
      });
      return Disposable.create(() => {});
    });
    vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mockImplementation(f => {
      permissionCall++;
      switch (permissionCall) {
        case 1:
        case 2:
          f({
            kubeConfig: kcSingle1,
            resources: ['resource1', 'resource2'],
            permitted: true,
            attrs: {},
          });
          break;
        case 3:
        case 4:
          f({
            kubeConfig: kcSingle2,
            resources: ['resource1', 'resource2'],
            permitted: true,
            attrs: {},
          });
          break;
        case 5:
        case 6:
          f({
            kubeConfig: kcSingle1,
            resources: ['resource3'],
            permitted: true,
            attrs: {},
          });
          break;
        case 7:
        case 8:
          f({
            kubeConfig: kcSingle2,
            resources: ['resource3'],
            permitted: true,
            attrs: {},
          });
          break;
      }
      return Disposable.create(() => {});
    });
    await manager.update(kc);
    expect(createdResource1InformerMock.start).toHaveBeenCalledTimes(2); // on resource1 for each context (resource2 and resource3 do not have informer declared)
  });

  test('informer is started for permitted resources only', async () => {
    const kcSingle1 = new KubeConfigSingleContext(kc, context1);
    const kcSingle2 = new KubeConfigSingleContext(kc, context2);
    let call = 0;
    let permissionCall = 0;
    vi.mocked(ContextHealthChecker.prototype.onReachable).mockImplementation(f => {
      call++;
      f({
        kubeConfig: call === 1 ? kcSingle1 : kcSingle2,
        contextName: call === 1 ? 'context1' : 'context2',
        checking: false,
        reachable: true,
      });
      return Disposable.create(() => {});
    });
    vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mockImplementation(f => {
      permissionCall++;
      switch (permissionCall) {
        case 1:
        case 2:
          f({
            kubeConfig: kcSingle1,
            resources: ['resource1', 'resource2'],
            permitted: true,
            attrs: {},
          });
          break;
        case 3:
        case 4:
          f({
            kubeConfig: kcSingle2,
            resources: ['resource1', 'resource2'],
            permitted: false,
            attrs: {},
          });
          break;
        case 5:
        case 6:
          f({
            kubeConfig: kcSingle1,
            resources: ['resource3'],
            permitted: true,
            attrs: {},
          });
          break;
        case 7:
        case 8:
          f({
            kubeConfig: kcSingle2,
            resources: ['resource3'],
            permitted: true,
            attrs: {},
          });
          break;
      }
      return Disposable.create(() => {});
    });
    await manager.update(kc);
    expect(createdResource1InformerMock.start).toHaveBeenCalledTimes(1); // on resource1 for context1 only (resource2 and resource3 do not have informer declared;, and resource1 is not permitted in context2)
  });

  describe('informer is started', async () => {
    let kcSingle1: KubeConfigSingleContext;
    let kcSingle2: KubeConfigSingleContext;
    beforeEach(async () => {
      kcSingle1 = new KubeConfigSingleContext(kc, context1);
      kcSingle2 = new KubeConfigSingleContext(kc, context2);
      let call = 0;
      let permissionCall = 0;
      vi.mocked(ContextHealthChecker.prototype.onReachable).mockImplementation(f => {
        call++;
        f({
          kubeConfig: call === 1 ? kcSingle1 : kcSingle2,
          contextName: call === 1 ? 'context1' : 'context2',
          checking: false,
          reachable: call === 1,
        });
        return Disposable.create(() => {});
      });
      vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mockImplementation(f => {
        permissionCall++;
        switch (permissionCall) {
          case 1:
          case 2:
            f({
              kubeConfig: kcSingle1,
              resources: ['resource1', 'resource2', 'events'],
              permitted: true,
              attrs: {},
            });
            break;
          case 3:
          case 4:
            f({
              kubeConfig: kcSingle2,
              resources: ['resource1', 'resource2'],
              permitted: true,
              attrs: {},
            });
            break;
          case 5:
          case 6:
            f({
              kubeConfig: kcSingle1,
              resources: ['resource3'],
              permitted: true,
              attrs: {},
            });
            break;
          case 7:
          case 8:
            f({
              kubeConfig: kcSingle2,
              resources: ['resource3'],
              permitted: true,
              attrs: {},
            });
            break;
        }
        return Disposable.create(() => {});
      });
    });

    test('cache updated with a change on resource count', async () => {
      vi.mocked(createdResource1InformerMock.onCacheUpdated).mockImplementation(f => {
        f({
          kubeconfig: kcSingle1,
          resourceName: 'resource1',
          countChanged: true,
        } as CacheUpdatedEvent);
        return {
          dispose: (): void => {},
        };
      });
      const onResourceUpdatedCB = vi.fn();
      const onResourceCountUpdatedCB = vi.fn();
      manager.onResourceUpdated(onResourceUpdatedCB);
      manager.onResourceCountUpdated(onResourceCountUpdatedCB);
      await manager.update(kc);
      // called twice: on resource1 for each context
      expect(createdResource1InformerMock.start).toHaveBeenCalledTimes(2);
      expect(onResourceUpdatedCB).toHaveBeenCalledTimes(2);
      expect(onResourceCountUpdatedCB).toHaveBeenCalledTimes(2);
    });

    test('cache updated without a change on resource count', async () => {
      vi.mocked(createdResource1InformerMock.onCacheUpdated).mockImplementation(f => {
        f({
          kubeconfig: kcSingle1,
          resourceName: 'resource1',
          countChanged: false,
        } as CacheUpdatedEvent);
        return {
          dispose: (): void => {},
        };
      });
      const onResourceUpdatedCB = vi.fn();
      const onResourceCountUpdatedCB = vi.fn();
      manager.onResourceUpdated(onResourceUpdatedCB);
      manager.onResourceCountUpdated(onResourceCountUpdatedCB);
      await manager.update(kc);
      // called twice: on resource1 for each context
      expect(createdResource1InformerMock.start).toHaveBeenCalledTimes(2);
      expect(onResourceUpdatedCB).toHaveBeenCalledTimes(2);
      expect(onResourceCountUpdatedCB).not.toHaveBeenCalled();
    });

    test('getResourcesCount', async () => {
      const listMock = vi.fn();
      vi.mocked(createdResource1InformerMock.start).mockReturnValue({
        list: listMock,
        get: vi.fn(),
      } as ObjectCache<KubernetesObject>);
      const listEventMock = vi.fn().mockReturnValue([{}]);
      vi.mocked(createdEventInformerMock.start).mockReturnValue({
        list: listEventMock,
        get: vi.fn(),
      } as ObjectCache<CoreV1Event>);
      listMock.mockReturnValue([{}, {}]);
      await manager.update(kc);
      const counts = manager.getResourcesCount();
      expect(counts).toEqual([
        {
          contextName: 'context1',
          resourceName: 'resource1',
          count: 2,
        },
        {
          contextName: 'context1',
          resourceName: 'events',
          count: 1,
        },
        {
          contextName: 'context2',
          resourceName: 'resource1',
          count: 2,
        },
      ]);
    });

    test('getActiveResourcesCount', async () => {
      const listMock = vi.fn();
      vi.mocked(createdResource1InformerMock.start).mockReturnValue({
        list: listMock,
        get: vi.fn(),
      } as ObjectCache<KubernetesObject>);
      listMock.mockReturnValue([
        {
          activeField: true,
        },
        {
          activeField: false,
        },
      ]);
      await manager.update(kc);
      const counts = manager.getActiveResourcesCount();
      expect(counts).toEqual([
        {
          contextName: 'context1',
          resourceName: 'resource1',
          count: 1,
        },
        {
          contextName: 'context2',
          resourceName: 'resource1',
          count: 1,
        },
      ]);
    });

    test('getResources with explicit context name', async () => {
      const listMock = vi.fn();
      vi.mocked(createdResource1InformerMock.start).mockReturnValue({
        list: listMock,
        get: vi.fn(),
      } as ObjectCache<KubernetesObject>);
      listMock.mockReturnValueOnce([{ metadata: { name: 'obj1' } }]);
      listMock.mockReturnValueOnce([{ metadata: { name: 'obj2' } }, { metadata: { name: 'obj3' } }]);
      await manager.update(kc);
      const resources1 = manager.getResources('resource1', 'context1');
      expect(resources1).toEqual([{ metadata: { name: 'obj1' } }]);
      const resources2 = manager.getResources('resource1', 'context2');
      expect(resources2).toEqual([{ metadata: { name: 'obj2' } }, { metadata: { name: 'obj3' } }]);
    });

    test('getResources without context names', async () => {
      const listMock = vi.fn();
      vi.mocked(createdResource1InformerMock.start).mockReturnValue({
        list: listMock,
        get: vi.fn(),
      } as ObjectCache<KubernetesObject>);
      listMock.mockReturnValueOnce([{ metadata: { name: 'obj1' } }]);
      listMock.mockReturnValueOnce([{ metadata: { name: 'obj2' } }, { metadata: { name: 'obj3' } }]);
      vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue(kcSingle1);
      await manager.update(kc);
      const resources = manager.getResources('resource1');
      expect(resources).toEqual([{ metadata: { name: 'obj1' } }]);
    });

    test('one offline informer clears all caches', async () => {
      const listMock = vi.fn();
      vi.mocked(createdResource1InformerMock.start).mockReturnValue({
        list: listMock,
        get: vi.fn(),
      } as ObjectCache<KubernetesObject>);
      listMock.mockReturnValueOnce([{ metadata: { name: 'obj1' } }]);
      listMock.mockReturnValueOnce([{ metadata: { name: 'obj2' } }, { metadata: { name: 'obj3' } }]);
      await manager.update(kc);
      const resources = manager.getResources('resource1', 'context1');
      // At this point, resources are in caches for both contexts
      expect(resources).toEqual([{ metadata: { name: 'obj1' } }]);

      expect(createdResource1InformerMock.onOffline).toHaveBeenCalledTimes(2);
      const onOfflineCB = vi.mocked(createdResource1InformerMock.onOffline).mock.calls[0]?.[0];
      assert(onOfflineCB);

      // Let's declare informer for resource1 in context1 offline
      onOfflineCB({
        kubeconfig: kcSingle1,
        resourceName: 'resource1',
        offline: true,
        reason: 'because',
      });

      listMock.mockReturnValueOnce([{ metadata: { name: 'obj2' } }, { metadata: { name: 'obj3' } }]);
      const resourcesAfter = manager.getResources('resource1', 'context1');

      // Caches for context1 are removed
      expect(resourcesAfter).toEqual([]);

      // Let's declare informer for resource1 in context2 offline
      onOfflineCB({
        kubeconfig: kcSingle2,
        resourceName: 'resource1',
        offline: true,
        reason: 'because',
      });

      const resourcesAfter2 = manager.getResources('resource1', 'context1');

      // Caches for context1 are removed
      expect(resourcesAfter2).toEqual([]);
    });

    test('getResourceDetails with existing resource', async () => {
      const listMock = vi.fn();
      const getMock = vi.fn();
      vi.mocked(createdResource1InformerMock.start).mockReturnValue({
        list: listMock,
        get: getMock,
      } as ObjectCache<KubernetesObject>);
      listMock.mockReturnValue([{ kind: 'Resource1', metadata: { name: 'obj1', namespace: 'ns1' } }]);
      getMock.mockReturnValue({ kind: 'Resource1', metadata: { name: 'obj1', namespace: 'ns1' } });
      await manager.update(kc);

      const result = manager.getResourceDetails('context1', 'resource1', 'obj1', 'ns1');
      expect(result).toEqual({ kind: 'Resource1', metadata: { name: 'obj1', namespace: 'ns1' } });
    });

    test('getResourceDetails with non-existing resource', async () => {
      const listMock = vi.fn();
      const getMock = vi.fn();
      vi.mocked(createdResource1InformerMock.start).mockReturnValue({
        list: listMock,
        get: getMock,
      } as ObjectCache<KubernetesObject>);
      listMock.mockReturnValue([{ kind: 'Resource1', metadata: { name: 'obj1', namespace: 'ns1' } }]);
      getMock.mockReturnValue(undefined);
      await manager.update(kc);

      const result = manager.getResourceDetails('context1', 'resource1', 'obj1', 'ns1');
      expect(result).toBeUndefined();
    });

    test('getResourceEvents', async () => {
      const cacheMock = {
        list: vi.fn(),
        get: vi.fn(),
      } as ObjectCache<CoreV1Event>;
      vi.mocked(createdEventInformerMock.start).mockReturnValue(cacheMock);
      const event1: CoreV1Event = { metadata: {}, involvedObject: { uid: 'uid1' } };
      vi.mocked(cacheMock.list).mockReturnValue([event1]);
      vi.mocked(cacheMock.get).mockReturnValue(event1);

      await manager.update(kc);

      const result = manager.getResourceEvents('context1', 'uid1');
      expect(result).toEqual([event1]);
    });

    test('object deleted', async () => {
      vi.mocked(createdResource1InformerMock.onObjectDeleted).mockImplementation(f => {
        f({
          kubeconfig: kcSingle1,
          resourceName: 'resource1',
          name: 'obj1',
          namespace: 'ns1',
        } as ObjectDeletedEvent);
        return {
          dispose: (): void => {},
        };
      });
      const onObjectDeletedCB = vi.fn();
      manager.onObjectDeleted(onObjectDeletedCB);
      await manager.update(kc);
      // called twice: on resource1 for each context
      expect(createdResource1InformerMock.start).toHaveBeenCalledTimes(2);
      expect(onObjectDeletedCB).toHaveBeenCalledTimes(2);
    });
  });
});

test('nothing is done when called again and kubeconfig does not change', async () => {
  ContextHealthChecker.prototype.onStateChange = vi.fn();
  ContextHealthChecker.prototype.onReachable = vi.fn();
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();

  await manager.update(kc);

  vi.mocked(ContextHealthChecker).mockClear();
  vi.mocked(ContextHealthChecker.prototype.start).mockClear();

  // check it is not called again if kubeconfig does not change
  await manager.update(kc);
  expect(ContextHealthChecker).not.toHaveBeenCalled();
  expect(ContextHealthChecker.prototype.start).not.toHaveBeenCalled();
  expect(ContextHealthChecker.prototype.dispose).not.toHaveBeenCalled();
});

test('HealthChecker is built and start is called for each context being changed', async () => {
  ContextHealthChecker.prototype.onStateChange = vi.fn();
  ContextHealthChecker.prototype.onReachable = vi.fn();
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();

  await manager.update(kc);

  // check it is called again if kubeconfig changes
  vi.mocked(ContextHealthChecker).mockClear();
  vi.mocked(ContextHealthChecker.prototype.start).mockClear();

  kcWith2contexts.users[0]!.certFile = 'file';
  kc.loadFromOptions(kcWith2contexts);
  await manager.update(kc);
  expect(ContextHealthChecker.prototype.dispose).toHaveBeenCalledTimes(1);
  expect(ContextHealthChecker).toHaveBeenCalledTimes(1);
  expect(ContextHealthChecker.prototype.start).toHaveBeenCalledTimes(1);
});

test('HealthChecker, PermissionsChecker and informers are disposed for each context being removed', async () => {
  vi.mocked(ContextHealthChecker).mockImplementation(
    class {
      private contextName;
      constructor(kubeConfig: KubeConfigSingleContext) {
        this.contextName = kubeConfig.getKubeConfig().currentContext;
      }
      onReachable = vi.fn((f: (e: ContextHealthState) => unknown) => {
        f({
          kubeConfig: {
            getNamespace: vi.fn().mockReturnValue(this.contextName),
          } as unknown as KubeConfigSingleContext,
          contextName: this.contextName,
          checking: false,
          reachable: true,
        });
        return Disposable.create(() => {});
      });
      onStateChange = vi.fn();
    } as unknown as typeof ContextHealthChecker,
  );

  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();

  vi.mocked(ContextPermissionsChecker).mockImplementation(
    class {
      private contextName: string;
      constructor(_kubeconfig: KubeConfigSingleContext, contextName: string, _request: ContextPermissionsRequest) {
        this.contextName = contextName;
      }
      onPermissionResult = vi.fn((f: (e: ContextPermissionResult) => unknown) => {
        f({
          permitted: true,
          resources: ['resource1'],
          kubeConfig: new KubeConfigSingleContext(
            kcWith2contexts,
            this.contextName === 'context1' ? context1 : context2,
          ),
          attrs: {},
        });
        return Disposable.create(() => {});
      });
    } as unknown as typeof ContextPermissionsChecker,
  );

  await manager.update(kc);

  // check when kubeconfig changes
  vi.mocked(ContextHealthChecker).mockClear();
  vi.mocked(ContextHealthChecker.prototype.start).mockClear();
  vi.mocked(ContextPermissionsChecker).mockClear();
  vi.mocked(ContextPermissionsChecker.prototype.start).mockClear();
  vi.mocked(ContextPermissionsChecker.prototype.dispose).mockClear();

  // we remove context1 from kubeconfig
  const kc1 = {
    contexts: [kcWith2contexts.contexts[1]],
    clusters: [kcWith2contexts.clusters[1]],
    users: [kcWith2contexts.users[1]],
    currentContext: undefined,
  } as unknown as KubeConfig;
  kc.loadFromOptions(kc1);
  await manager.update(kc);
  expect(ContextHealthChecker.prototype.dispose).toHaveBeenCalledTimes(1);
  expect(ContextHealthChecker).toHaveBeenCalledTimes(0);
  expect(ContextHealthChecker.prototype.start).toHaveBeenCalledTimes(0);

  expect(ContextPermissionsChecker.prototype.dispose).toHaveBeenCalledTimes(2); // one for namespaced, one for non-namespaced

  expect(createdResource1InformerMock.dispose).toHaveBeenCalledTimes(1); // for resource1 on context1
});

test('getHealthCheckersStates calls getState for each health checker', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();

  vi.mocked(ContextHealthChecker).mockImplementation(
    class {
      private contextName;
      constructor(kubeConfig: KubeConfigSingleContext) {
        this.contextName = kubeConfig.getKubeConfig().currentContext;
      }
      onReachable = vi.fn();
      onStateChange = vi.fn();
      getState = vi.fn(() => {
        return {
          kubeConfig: new KubeConfigSingleContext(
            kcWith2contexts,
            this.contextName === 'context1' ? context1 : context2,
          ),
          contextName: this.contextName,
          checking: this.contextName === 'context1' ? true : false,
          reachable: false,
        };
      });
    } as unknown as typeof ContextHealthChecker,
  );

  await manager.update(kc);

  const result = manager.getHealthCheckersStates();
  const expectedMap = new Map<string, ContextHealthState>();
  expectedMap.set('context1', {
    kubeConfig: new KubeConfigSingleContext(kcWith2contexts, context1),
    contextName: 'context1',
    checking: true,
    reachable: false,
  });
  expect(result).toEqual(expectedMap);
});

test('getPermissions calls getPermissions for each permissions checker', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();

  const kcSingle1 = new KubeConfigSingleContext(kc, context1);
  const kcSingle2 = new KubeConfigSingleContext(kc, context2);
  let call = 0;
  ContextHealthChecker.prototype.onStateChange = vi.fn();
  ContextHealthChecker.prototype.onReachable = vi.fn().mockImplementation((f: (e: ContextHealthState) => unknown) => {
    call++;
    f({
      kubeConfig: call === 1 ? kcSingle1 : kcSingle2,
      contextName: call === 1 ? 'context1' : 'context2',
      checking: false,
      reachable: true,
    });
    return Disposable.create(() => {});
  });
  ContextPermissionsChecker.prototype.onPermissionResult = vi.fn();

  await manager.update(kc);
  manager.getPermissions();

  expect(ContextPermissionsChecker.prototype.getPermissions).toHaveBeenCalledTimes(2);
});

test('dispose calls dispose for each health checker', async () => {
  ContextHealthChecker.prototype.onStateChange = vi.fn();
  ContextHealthChecker.prototype.onReachable = vi.fn();
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();
  await manager.update(kc);
  manager.dispose();
  expect(ContextHealthChecker.prototype.dispose).toHaveBeenCalledTimes(1);
});

test('dispose calls dispose for each permissions checker', async () => {
  ContextHealthChecker.prototype.onStateChange = vi.fn();
  ContextPermissionsChecker.prototype.onPermissionResult = vi.fn();
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();

  const kcSingle1 = new KubeConfigSingleContext(kc, context1);
  const kcSingle2 = new KubeConfigSingleContext(kc, context2);
  let call = 0;
  ContextHealthChecker.prototype.onReachable = vi.fn().mockImplementation((f: (e: ContextHealthState) => unknown) => {
    call++;
    f({
      kubeConfig: call === 1 ? kcSingle1 : kcSingle2,
      contextName: call === 1 ? 'context1' : 'context2',
      checking: false,
      reachable: true,
    } as ContextHealthState);
    return Disposable.create(() => {});
  });

  await manager.update(kc);
  manager.dispose();
  expect(ContextPermissionsChecker.prototype.dispose).toHaveBeenCalledTimes(2);
});

test('only current context is monitored', async () => {
  ContextHealthChecker.prototype.onStateChange = vi.fn();
  ContextHealthChecker.prototype.onReachable = vi.fn();
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring');
  vi.spyOn(manager, 'stopMonitoring');
  await manager.update(kc);
  expect(manager.startMonitoring).toHaveBeenCalledWith(expect.anything(), 'context1');

  // change current context from context1 to context2
  vi.mocked(manager.startMonitoring).mockClear();
  vi.mocked(manager.stopMonitoring).mockClear();
  const kcWith2contextsChangeCurrent = {
    ...kcWith2contexts,
    currentContext: 'context2',
  };
  kc.loadFromOptions(kcWith2contextsChangeCurrent);
  await manager.update(kc);
  expect(manager.stopMonitoring).toHaveBeenCalledWith('context1');
  expect(manager.startMonitoring).toHaveBeenCalledWith(expect.anything(), 'context2');

  // no more current context
  vi.mocked(manager.startMonitoring).mockClear();
  vi.mocked(manager.stopMonitoring).mockClear();
  const kcWith2contextsNoCurrent = {
    ...kcWith2contexts,
    currentContext: undefined,
  };
  kc.loadFromOptions(kcWith2contextsNoCurrent);
  await manager.update(kc);
  expect(manager.stopMonitoring).toHaveBeenCalledWith('context2');
  expect(manager.startMonitoring).not.toHaveBeenCalled();
});

test('get currentContext', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  const currentContext = manager.currentContext;
  expect(currentContext?.getKubeConfig().currentContext).toEqual('context1');
});

test('setCurrentContext sets the current context', async () => {
  vol.fromJSON({
    '/path/to/config': JSON.stringify(kcWith2contexts),
  });
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  const currentContext = manager.currentContext;
  expect(currentContext?.getKubeConfig().currentContext).toEqual('context1');

  vi.mocked(kubernetes.getKubeconfig).mockReturnValue({
    path: '/path/to/config',
  } as Uri);

  await manager.setCurrentContext('context2');
  const content = vol.readFileSync('/path/to/config', 'utf-8');
  expect(content).toContain('current-context: context2');
});

test('onCurrentContextChange is fired', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  const listener = vi.fn();
  manager.onCurrentContextChange(listener);
  await manager.update(kc);
  expect(listener).toHaveBeenCalledOnce();
});

test('onCurrentContextChange is fired only when current context changes', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWith2contexts);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  const listener = vi.fn();
  manager.onCurrentContextChange(listener);
  await manager.update(kc);
  expect(listener).toHaveBeenCalledOnce();

  // context2 is removed, but context1 is still current one
  listener.mockClear();
  kc.loadFromOptions(kcWithContext1asDefault);
  await manager.update(kc);
  expect(listener).not.toHaveBeenCalled();

  // change current context
  listener.mockClear();
  kc.loadFromOptions(kcWithContext2asDefault);
  await manager.update(kc);
  expect(listener).toHaveBeenCalledOnce();
});

test('deleteObject when no current context', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithNoCurrentContext);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  await manager.deleteObject('Resource4', 'resource-name', 'ns1');
  expect(console.warn).toHaveBeenCalledWith('delete object: no current context');
});

test('deleteObject with unhandled resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  await manager.deleteObject('Unknown', 'resource-name', 'ns1');
  expect(console.error).toHaveBeenCalledWith('delete object: no handler for kind Unknown');
});

test('deleteObject with non deletable resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  await manager.deleteObject('NonDeletable', 'resource-name', 'ns1');
  expect(console.error).toHaveBeenCalledWith('delete object: no handler for kind NonDeletable');
});

test('deleteObject on context namespace', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  await manager.deleteObject('Resource4', 'resource-name');
  expect(window.showInformationMessage).toHaveBeenCalled();
  expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'ns1');
});

test('deleteObject on other namespace', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  await manager.deleteObject('Resource4', 'resource-name', 'other-ns');
  expect(window.showInformationMessage).toHaveBeenCalled();
  expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
});

test('deleteObject handler returns KubernetesObject', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(manager, 'handleStatus');
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  resource4DeleteObjectMock.mockImplementation((): KubernetesObject => {
    return {
      apiVersion: 'v1',
      kind: 'Resource4',
      metadata: { name: 'resource-name' },
    };
  });
  await manager.deleteObject('Resource4', 'resource-name', 'other-ns');
  expect(window.showInformationMessage).toHaveBeenCalled();
  expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
  expect(manager.handleStatus).not.toHaveBeenCalled();
});

test('deleteObject handler returns a failure Status', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(manager, 'handleStatus');
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  const status = {
    kind: 'Status',
    status: 'Failure',
    message: 'an error message',
  };
  resource4DeleteObjectMock.mockReturnValue(status);
  await manager.deleteObject('Resource4', 'resource-name', 'other-ns');
  expect(window.showInformationMessage).toHaveBeenCalled();
  expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
  expect(manager.handleStatus).toHaveBeenCalledWith(status, 'deletion of Resource4 resource-name');
});

// Some kinds (Ingress, ConfigMap, etc.) return a successful Status instead of the deleted object
test('deleteObject handler returns a successful Status', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(manager, 'handleStatus');
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  resource4DeleteObjectMock.mockReturnValue({
    kind: 'Status',
    status: 'Success',
    details: { name: 'resource-name' },
  });
  await manager.deleteObject('Resource4', 'resource-name', 'other-ns');
  expect(window.showInformationMessage).toHaveBeenCalled();
  expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
  expect(manager.handleStatus).not.toHaveBeenCalled();
  expect(window.showNotification).not.toHaveBeenCalled();
});

test('deleteObject handler returns a Status without status field', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(manager, 'handleStatus');
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  const status = {
    kind: 'Status',
  };
  resource4DeleteObjectMock.mockReturnValue(status);
  await manager.deleteObject('Resource4', 'resource-name', 'other-ns');
  expect(manager.handleStatus).toHaveBeenCalledWith(status, 'deletion of Resource4 resource-name');
});

test('deleteObject handler throws status embedded in ApiException', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(manager, 'handleStatus');
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  const status = {
    kind: 'Status',
    code: 400,
    reason: 'Bad Request',
    status: 'Failure',
    details: {
      kind: 'Resource4',
    },
  };
  resource4DeleteObjectMock.mockRejectedValue(new ApiException(400, 'Bad Request', JSON.stringify(status), {}));
  await manager.deleteObject('Resource4', 'resource-name', 'other-ns');
  expect(window.showInformationMessage).toHaveBeenCalled();
  expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
  expect(manager.handleStatus).toHaveBeenCalledWith(status, 'deletion of Resource4 resource-name');
  expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('api.error', {
    code: 400,
    reason: 'Bad Request',
    status: 'Failure',
    kind: 'Resource4',
  });
});

test('deleteObject handler throws a non-Status in ApiException', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(manager, 'handleStatus');
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  resource4DeleteObjectMock.mockRejectedValue(
    new ApiException(
      400,
      'Bad Request',
      JSON.stringify({
        kind: 'NotStatus',
      }),
      {},
    ),
  );
  await expect(() => manager.deleteObject('Resource4', 'resource-name', 'other-ns')).rejects.toThrow(
    /Message: Bad Request/,
  );
  expect(window.showInformationMessage).toHaveBeenCalled();
  expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
  expect(manager.handleStatus).not.toHaveBeenCalled();
});

test('deleteObject handler throws a non-ApiException', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(manager, 'handleStatus');
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  const error = new Error('an error');
  resource4DeleteObjectMock.mockRejectedValue(error);
  await expect(() => manager.deleteObject('Resource4', 'resource-name', 'other-ns')).rejects.toThrow(error);
  expect(window.showInformationMessage).toHaveBeenCalled();
  expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
  expect(manager.handleStatus).not.toHaveBeenCalled();
});

describe('patchSubresource', () => {
  function createMockResponse(statusCode: number, body: string, headers: Record<string, string> = {}): void {
    vi.mocked(https.request).mockImplementation(
      (_url: unknown, _opts: unknown, callback?: (res: IncomingMessage) => void) => {
        const res = {
          statusCode,
          headers,
          setEncoding: vi.fn(),
          on: vi.fn((event: string, handler: (chunk?: Buffer) => void) => {
            if (event === 'data') {
              handler(Buffer.from(body));
            }
            if (event === 'end') {
              handler();
            }
          }),
        } as unknown as IncomingMessage;
        callback?.(res);
        return {
          on: vi.fn(),
          write: vi.fn(),
          end: vi.fn(),
        } as unknown as ClientRequest;
      },
    );
  }

  async function createManagerWithCluster(server: string): Promise<TestContextsManager> {
    const kc = new KubeConfig();
    kc.loadFromOptions({
      contexts: [{ name: 'ctx', cluster: 'cluster', user: 'user', namespace: 'ns1' }],
      clusters: [{ name: 'cluster', server }],
      users: [{ name: 'user' }],
      currentContext: 'ctx',
    });
    const manager = new TestContextsManager();
    vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    await manager.update(kc);
    return manager;
  }

  test('throws when no current context', async () => {
    const kc = new KubeConfig();
    kc.loadFromOptions(kcWithNoCurrentContext);
    const manager = new TestContextsManager();
    vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    await manager.update(kc);

    await expect(manager.patchSubresource('v1', 'pods', 'my-pod', 'status', {})).rejects.toThrow('no current context');
  });

  test('builds correct URL for grouped API version with namespace', async () => {
    createMockResponse(200, '{}');
    const manager = await createManagerWithCluster('https://k8s.example.com');

    await manager.patchSubresource(
      'certificates.k8s.io/v1',
      'certificatesigningrequests',
      'my-csr',
      'approval',
      { status: {} },
      'my-ns',
    );

    expect(https.request).toHaveBeenCalledWith(
      new URL(
        '/apis/certificates.k8s.io/v1/namespaces/my-ns/certificatesigningrequests/my-csr/approval',
        'https://k8s.example.com',
      ),
      expect.objectContaining({ method: 'PATCH' }),
      expect.any(Function),
    );
  });

  test('builds correct URL for core API version without namespace', async () => {
    createMockResponse(200, '{}');
    const manager = await createManagerWithCluster('https://k8s.example.com');

    await manager.patchSubresource('v1', 'nodes', 'my-node', 'status', { status: {} });

    expect(https.request).toHaveBeenCalledWith(
      new URL('/api/v1/nodes/my-node/status', 'https://k8s.example.com'),
      expect.objectContaining({ method: 'PATCH' }),
      expect.any(Function),
    );
  });

  test('sends merge-patch content type and JSON body', async () => {
    createMockResponse(200, '{}');
    const manager = await createManagerWithCluster('https://k8s.example.com');
    const body = { spec: { replicas: 3 } };

    await manager.patchSubresource('apps/v1', 'deployments', 'my-deploy', 'scale', body, 'default');

    expect(https.request).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        headers: expect.objectContaining({
          'Content-Type': 'application/merge-patch+json',
        }),
      }),
      expect.any(Function),
    );
    const mockReq = vi.mocked(https.request).mock.results[0]?.value as ClientRequest;
    expect(mockReq.write).toHaveBeenCalledWith(JSON.stringify(body));
  });

  test('rejects with ApiResourceError on non-2xx status without displaying a notification', async () => {
    createMockResponse(409, '{"message":"conflict"}');
    const manager = await createManagerWithCluster('https://k8s.example.com');

    const failure = manager.patchSubresource('v1', 'pods', 'my-pod', 'status', {});
    await expect(failure).rejects.toBeInstanceOf(ApiResourceError);
    await expect(failure).rejects.toMatchObject({
      name: 'ApiResourceError',
      statusCode: 409,
      retryAfter: undefined,
      message: expect.stringContaining('conflict'),
    });
    expect(window.showNotification).not.toHaveBeenCalled();
  });

  test('preserves Retry-After on a throttled response', async () => {
    createMockResponse(429, '{"message":"too many requests"}', { 'retry-after': '5' });
    const manager = await createManagerWithCluster('https://k8s.example.com');

    await expect(manager.patchSubresource('v1', 'pods', 'my-pod', 'status', {})).rejects.toMatchObject({
      name: 'ApiResourceError',
      statusCode: 429,
      retryAfter: '5',
      message: expect.stringContaining('too many requests'),
    });
    expect(telemetryLoggerMock.logUsage).not.toHaveBeenCalledWith('patch.subresource', expect.anything());
  });

  test.each(['https://k8s.example.com/k8s/clusters/c-1', 'https://k8s.example.com/k8s/clusters/c-1/'])(
    'preserves the cluster server path prefix in %s',
    async server => {
      createMockResponse(200, '{}');
      const manager = await createManagerWithCluster(server);

      await manager.patchSubresource('apps/v1', 'deployments', 'my-deploy', 'scale', {}, 'default');

      expect(https.request).toHaveBeenCalledWith(
        new URL('https://k8s.example.com/k8s/clusters/c-1/apis/apps/v1/namespaces/default/deployments/my-deploy/scale'),
        expect.anything(),
        expect.any(Function),
      );
    },
  );

  test.each([
    '',
    '.',
    '..',
    '/v1',
    'apps/',
    'apps/v1/extra',
    'apps/../v1',
    'v1?x=1',
    'v1#status',
    'apps\\v1',
    '%2e%2e',
  ])('rejects invalid API version %j before sending a request', async apiVersion => {
    const manager = await createManagerWithCluster('https://k8s.example.com');

    await expect(manager.patchSubresource(apiVersion, 'pods', 'my-pod', 'status', {})).rejects.toThrow();
    expect(https.request).not.toHaveBeenCalled();
  });

  describe.each(['resource', 'name', 'subresource', 'namespace'] as const)('validates %s', field => {
    test.each(['', '.', '..', 'x/../y', 'x\\y', 'x?y', 'x#y', '%2e%2e', 'x y', 'x\ny'])(
      'rejects unsafe path segment %j before sending a request',
      async segment => {
        const manager = await createManagerWithCluster('https://k8s.example.com');
        const target = {
          resource: 'pods',
          name: 'my-pod',
          subresource: 'status',
          namespace: 'default',
          [field]: segment,
        };

        await expect(
          manager.patchSubresource('v1', target.resource, target.name, target.subresource, {}, target.namespace),
        ).rejects.toThrow('invalid path segment');
        expect(https.request).not.toHaveBeenCalled();
      },
    );
  });

  function mockRequestEvents(respond: (res: EventEmitter, req: EventEmitter) => void): void {
    vi.mocked(https.request).mockImplementation(
      (_url: unknown, _opts: unknown, callback?: (res: IncomingMessage) => void) => {
        const res = new EventEmitter();
        Object.assign(res, { setEncoding: vi.fn() });
        const req = new EventEmitter();
        Object.assign(req, {
          write: vi.fn(),
          end: (): void => {
            callback?.(res as IncomingMessage);
            respond(res, req);
          },
          destroy: vi.fn((error: Error): void => {
            req.emit('error', error);
          }),
        });
        return req as ClientRequest;
      },
    );
  }

  test('rejects request errors without reporting success', async () => {
    const error = new Error('ECONNREFUSED');
    mockRequestEvents((_res, req) => req.emit('error', error));
    const manager = await createManagerWithCluster('https://k8s.example.com');

    await expect(manager.patchSubresource('v1', 'pods', 'my-pod', 'status', {})).rejects.toBe(error);
    expect(telemetryLoggerMock.logUsage).not.toHaveBeenCalledWith('patch.subresource', expect.anything());
  });

  test('rejects an interrupted response without reporting success', async () => {
    const error = new Error('connection reset');
    mockRequestEvents(res => {
      res.emit('data', Buffer.from('{"partial":'));
      res.emit('error', error);
    });
    const manager = await createManagerWithCluster('https://k8s.example.com');

    await expect(manager.patchSubresource('v1', 'pods', 'my-pod', 'status', {})).rejects.toBe(error);
    expect(telemetryLoggerMock.logUsage).not.toHaveBeenCalledWith('patch.subresource', expect.anything());
  });

  test('destroys a stalled request and rejects on timeout', async () => {
    mockRequestEvents((_res, req) => req.emit('timeout'));
    const manager = await createManagerWithCluster('https://k8s.example.com');

    await expect(manager.patchSubresource('v1', 'pods', 'my-pod', 'status', {})).rejects.toThrow(
      'patch subresource: request timed out',
    );
    expect(https.request).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ timeout: ContextsManager.DEFAULT_TIMEOUT_MS }),
      expect.any(Function),
    );
    const req = vi.mocked(https.request).mock.results[0]?.value as ClientRequest;
    expect(req.destroy).toHaveBeenCalledWith(expect.any(Error));
    expect(telemetryLoggerMock.logUsage).not.toHaveBeenCalledWith('patch.subresource', expect.anything());
  });
});

describe('deleteObjectInternal without notifications', () => {
  let manager: TestContextsManager;

  beforeEach(async () => {
    const kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    manager = new TestContextsManager();
    vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    await manager.update(kc);
  });

  function expectNoUserInteraction(): void {
    expect(window.showInformationMessage).not.toHaveBeenCalled();
    expect(window.showNotification).not.toHaveBeenCalled();
    expect(window.showErrorMessage).not.toHaveBeenCalled();
  }

  test('deletes in the requested namespace without prompting', async () => {
    resource4DeleteObjectMock.mockResolvedValue({ kind: 'Status', status: 'Success' });

    await manager.deleteObjectInternal('example.com/v1', 'Resource4', 'resource-name', 'other-ns', false);

    expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
    expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('delete.resource4');
    expectNoUserInteraction();
  });

  test('defaults to the current context namespace', async () => {
    resource4DeleteObjectMock.mockResolvedValue({ kind: 'Resource4', metadata: { name: 'resource-name' } });

    await manager.deleteObjectInternal(undefined, 'Resource4', 'resource-name', undefined, false);

    expect(resource4DeleteObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'ns1');
    expectNoUserInteraction();
  });

  test('rejects a missing current context before calling the handler', async () => {
    vi.spyOn(manager, 'currentContext', 'get').mockReturnValue(undefined);

    await expect(
      manager.deleteObjectInternal(undefined, 'Resource4', 'resource-name', undefined, false),
    ).rejects.toThrow('no current context');
    expect(resource4DeleteObjectMock).not.toHaveBeenCalled();
    expectNoUserInteraction();
  });

  test.each(['Unknown', 'NonDeletable'])('rejects a resource kind without a delete handler: %s', async kind => {
    await expect(manager.deleteObjectInternal(undefined, kind, 'resource-name', undefined, false)).rejects.toThrow(
      `no handler for kind ${kind}`,
    );
    expect(resource4DeleteObjectMock).not.toHaveBeenCalled();
    expectNoUserInteraction();
  });

  test.each([403, 404, 409, 429])('exposes HTTP %i failures as ApiResourceError with retry information', async code => {
    const error = new ApiException(code, 'request failed', JSON.stringify({ kind: 'Status', code }), {
      'retry-after': '5',
    });
    resource4DeleteObjectMock.mockRejectedValue(error);

    const failure = manager.deleteObjectInternal(undefined, 'Resource4', 'resource-name', undefined, false);
    await expect(failure).rejects.toBeInstanceOf(ApiResourceError);
    await expect(failure).rejects.toMatchObject({
      name: 'ApiResourceError',
      message: error.message,
      statusCode: code,
      retryAfter: '5',
    });
    expect(telemetryLoggerMock.logUsage).not.toHaveBeenCalledWith('delete.resource4');
    expectNoUserInteraction();
  });

  test('normalizes an API failure with an unstructured body', async () => {
    const error = new ApiException(500, 'Internal Server Error', 'invalid JSON', {});
    resource4DeleteObjectMock.mockRejectedValue(error);

    await expect(
      manager.deleteObjectInternal(undefined, 'Resource4', 'resource-name', undefined, false),
    ).rejects.toMatchObject({
      name: 'ApiResourceError',
      message: error.message,
      statusCode: 500,
      retryAfter: undefined,
    });
    expectNoUserInteraction();
  });

  test('normalizes an API failure with a deserialized Status body', async () => {
    const error = new ApiException(404, 'Not Found', { kind: 'Status', code: 404, message: 'not found' }, {});
    resource4DeleteObjectMock.mockRejectedValue(error);

    await expect(
      manager.deleteObjectInternal(undefined, 'Resource4', 'resource-name', undefined, false),
    ).rejects.toMatchObject({
      name: 'ApiResourceError',
      message: error.message,
      statusCode: 404,
      retryAfter: undefined,
    });
    expectNoUserInteraction();
  });

  test.each([
    { kind: 'Status', status: 'Failure', code: 403, message: 'forbidden' },
    { kind: 'Status', code: 403, reason: 'Forbidden' },
  ])('rejects an unsuccessful Status response: %j', async status => {
    resource4DeleteObjectMock.mockResolvedValue(status);

    await expect(
      manager.deleteObjectInternal(undefined, 'Resource4', 'resource-name', undefined, false),
    ).rejects.toMatchObject({
      name: 'ApiResourceError',
      statusCode: 403,
      retryAfter: undefined,
    });
    expect(telemetryLoggerMock.logUsage).not.toHaveBeenCalledWith('delete.resource4');
    expectNoUserInteraction();
  });

  test('preserves the original transport error', async () => {
    const error = new Error('ECONNRESET');
    resource4DeleteObjectMock.mockRejectedValue(error);

    await expect(manager.deleteObjectInternal(undefined, 'Resource4', 'resource-name', undefined, false)).rejects.toBe(
      error,
    );
    expect(telemetryLoggerMock.logUsage).not.toHaveBeenCalledWith('delete.resource4');
    expectNoUserInteraction();
  });
});

test('searchBySelector when no current context', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithNoCurrentContext);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.searchBySelector('Resource4', {}, 'ns1');
  expect(console.warn).toHaveBeenCalledWith('search by selector: no current context');
});

test('searchBySelector with unhandled resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.searchBySelector('Unknown', {}, 'ns1');
  expect(console.error).toHaveBeenCalledWith('search by selector: no handler for kind Unknown');
});

test('searchBySelector with non searchable resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.searchBySelector('NonSearchable', {}, 'ns1');
  expect(console.error).toHaveBeenCalledWith('search by selector: no handler for kind NonSearchable');
});

test('searchBySelector on context namespace', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.searchBySelector(
    'Resource4',
    { labelSelector: 'name=test', fieldSelector: 'status.phase=Active' },
    'ns1',
  );
  expect(resource4SearchBySelectorMock).toHaveBeenCalledWith(
    expect.anything(),
    { labelSelector: 'name=test', fieldSelector: 'status.phase=Active' },
    'ns1',
  );
});

test('searchBySelector on other namespace', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.searchBySelector(
    'Resource4',
    { labelSelector: 'name=test', fieldSelector: 'status.phase=Active' },
    'other-ns',
  );
  expect(resource4SearchBySelectorMock).toHaveBeenCalledWith(
    expect.anything(),
    { labelSelector: 'name=test', fieldSelector: 'status.phase=Active' },
    'other-ns',
  );
});

test('searchBySelector handler returns KubernetesObject', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(manager, 'handleStatus');
  await manager.update(kc);
  const resource = {
    apiVersion: 'v1',
    kind: 'Resource4',
    metadata: { name: 'resource-name' },
  };
  resource4SearchBySelectorMock.mockImplementation((): KubernetesObject[] => {
    return [resource];
  });
  const result = await manager.searchBySelector('Resource4', {}, 'other-ns');
  expect(resource4SearchBySelectorMock).toHaveBeenCalledWith(expect.anything(), {}, 'other-ns');
  expect(result).toEqual([resource]);
});

test('restartObject when no current context', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithNoCurrentContext);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.restartObject('Resource4', 'resource-name', 'ns1');
  expect(console.warn).toHaveBeenCalledWith('restart object: no current context');
});

test('restartObject with unhandled resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.restartObject('Unknown', 'resource-name', 'ns1');
  expect(console.error).toHaveBeenCalledWith('restart object: no handler for kind Unknown');
});

test('restartObject with non restartable resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.restartObject('NonRestartable', 'resource-name', 'ns1');
  expect(console.error).toHaveBeenCalledWith('restart object: no handler for kind NonRestartable');
});

test('restartObject on context namespace', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.restartObject('Resource4', 'resource-name', 'ns1');
  expect(resource4RestartObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'ns1');
  expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('restart.object', {
    kind: 'Resource4',
  });
});

test('restartObject on other namespace', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.restartObject('Resource4', 'resource-name', 'other-ns');
  expect(resource4RestartObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns');
});

test('scaleObject when no current context', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithNoCurrentContext);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.scaleObject('Resource4', 'resource-name', 'ns1', 1);
  expect(console.warn).toHaveBeenCalledWith('scale object: no current context');
});

test('scaleObject with unhandled resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.scaleObject('unknown', 'resource-name', 'ns1', 1);
  expect(console.error).toHaveBeenCalledWith('scale object: no handler for kind unknown');
});

test('scaleObject dispatches to the resource factory with the requested replica count', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.scaleObject('Resource4', 'resource-name', 'ns1', 4);
  expect(resource4ScaleObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'ns1', 4);
  expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('scale.object', {
    kind: 'Resource4',
  });
});

test('scaleObject on other namespace', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.scaleObject('Resource4', 'resource-name', 'other-ns', 4);
  expect(resource4ScaleObjectMock).toHaveBeenCalledWith(expect.anything(), 'resource-name', 'other-ns', 4);
});

test('scaleObject shows error message when scaling fails', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  resource4ScaleObjectMock.mockRejectedValueOnce(new Error('forbidden'));
  await manager.update(kc);
  await manager.scaleObject('Resource4', 'resource-name', 'ns1', 4);
  expect(window.showErrorMessage).toHaveBeenCalledWith('Unable to scale resource4 resource-name: forbidden');
});

test('waitForObjectDeletion when no current context', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithNoCurrentContext);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.waitForObjectDeletion('Resource5', 'resource-name', 'ns1');
  expect(console.warn).toHaveBeenCalledWith('wait deletion: no current context');
});

test('waitForObjectDeletion with unhandled resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.waitForObjectDeletion('unknown', 'resource-name', 'ns1');
  expect(console.error).toHaveBeenCalledWith('wait deletion: no handler for resource unknown');
});

test('waitForObjectDeletion with non readable resource', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  await manager.update(kc);
  await manager.waitForObjectDeletion('Resource4', 'resource-name', 'ns1');
  expect(console.error).toHaveBeenCalledWith('wait deletion: no handler for resource Resource4');
});

describe('with fake timers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('waitForObjectDeletion on context namespace should return false after timeout', async () => {
    const kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    const manager = new TestContextsManager();
    vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    await manager.update(kc);
    resource5ReadObjectMock.mockResolvedValue({} as KubernetesObject);
    const promise = manager.waitForObjectDeletion('resource5', 'resource-name', 'ns1', 100);
    vi.advanceTimersByTime(110);
    const result = await promise;
    expect(result).toBe(false);
  });

  test('waitForObjectDeletion on context namespace should return true if object is already non preseent', async () => {
    const kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    const manager = new TestContextsManager();
    vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    await manager.update(kc);
    resource5ReadObjectMock.mockRejectedValue(new ApiException(404, 'Not Found', 'Not Found', {}));
    const result = await manager.waitForObjectDeletion('resource5', 'resource-name', 'ns1', 100);
    expect(result).toBe(true);
  });

  test('waitForObjectDeletion on context namespace should return true when object is deleted', async () => {
    const kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    const manager = new TestContextsManager();
    vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    const onObjectDeletedSpy = vi.spyOn(manager, 'onObjectDeleted');
    await manager.update(kc);
    resource5ReadObjectMock.mockResolvedValue({} as KubernetesObject);
    const promise = manager.waitForObjectDeletion('resource5', 'resource-name', 'ns1', 100);
    vi.advanceTimersByTime(10);
    expect(onObjectDeletedSpy).toHaveBeenCalledWith(expect.anything());
    const callback = onObjectDeletedSpy.mock.calls[0][0];
    callback({ contextName: 'ctx1', resourceName: 'resource5', name: 'resource-name', namespace: 'ns1' });
    const result = await promise;
    expect(result).toBe(true);
  });
});

describe.each([
  {
    objects: [
      { kind: 'Shark', name: 'jaws', namespace: 'ns1' },
      { kind: 'Shark', name: 'megalodon', namespace: 'ns1' },
    ],
    message: '2 Sharks',
  },
  {
    objects: [
      { kind: 'Shark', name: 'jaws', namespace: 'ns1' },
      { kind: 'Shark', name: 'megalodon', namespace: 'ns1' },
      { kind: 'Whale', name: 'moby-dick', namespace: 'ns1' },
    ],
    message: '2 Sharks, 1 Whale',
  },
])('getTextualObjectsList', ({ objects, message }) => {
  test(message, () => {
    const manager = new TestContextsManager();
    const result = manager.getTextualObjectsList(objects);
    expect(result).toEqual(message);
  });
});

describe.each([
  {
    count: 1,
    kind: 'Shark',
    message: 'Shark',
  },
  {
    count: 2,
    kind: 'Shark',
    message: 'Sharks',
  },
  {
    count: 2,
    kind: 'Ingress',
    message: 'Ingresses',
  },
  {
    count: 1,
    kind: 'Ingress',
    message: 'Ingress',
  },
])('getPluralized', ({ count, kind, message }) => {
  test(message, () => {
    const manager = new TestContextsManager();
    const result = manager.getPluralized(count, kind);
    expect(result).toEqual(message);
  });
});

describe('startMonitoring is called with limited resources', async () => {
  let manager: TestContextsManager;
  let kc: KubeConfig;

  beforeEach(async () => {
    ContextHealthChecker.prototype.onStateChange = vi.fn();
    ContextHealthChecker.prototype.onReachable = vi.fn();
    ContextPermissionsChecker.prototype.onPermissionResult = vi.fn();
    kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    manager = new TestContextsManager();
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});

    await manager.startMonitoring(new KubeConfigSingleContext(kc, context1), 'ctx1', { resources: ['resource1b'] });
  });

  test('stopMonitoring is called on same context', () => {
    expect(manager.stopMonitoring).toHaveBeenCalledWith('ctx1');
  });

  test('informers are started for limited resources only', () => {
    expect(ContextHealthChecker.prototype.onReachable).toHaveBeenCalledOnce();
    const healthCheckCallback = vi.mocked(ContextHealthChecker.prototype.onReachable).mock.calls[0][0];
    expect(healthCheckCallback).toBeDefined();
    healthCheckCallback!({
      kubeConfig: new KubeConfigSingleContext(kc, context1),
      contextName: 'ctx1',
      checking: false,
      reachable: true,
    });
    expect(ContextPermissionsChecker.prototype.onPermissionResult).toHaveBeenCalledTimes(2);
    const permissionCallback = vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mock.calls[1][0];
    expect(permissionCallback).toBeDefined();
    permissionCallback!({
      kubeConfig: new KubeConfigSingleContext(kc, context1),
      resources: ['resource1', 'resource2', 'resource1b'],
      permitted: true,
      attrs: {},
    });
    expect(createdResource1InformerMock.start).not.toHaveBeenCalled();
    expect(createdResource1bInformerMock.start).toHaveBeenCalledOnce();
  });
});

describe('refreshContextState is called with limited resources', async () => {
  let manager: TestContextsManager;

  beforeEach(async () => {
    manager = new TestContextsManager();
    await manager.refreshContextState('ctx1', { resources: ['resource1b'] });
  });

  test('telemetry is sent', () => {
    expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('refreshContextState.connectOptions.resources', {
      resources: ['resource1b'],
    });
  });
});

describe('refreshContextState is called without limited resources', async () => {
  let manager: TestContextsManager;

  beforeEach(async () => {
    manager = new TestContextsManager();
    await manager.refreshContextState('ctx1');
  });

  test('telemetry is not sent', () => {
    expect(telemetryLoggerMock.logUsage).not.toHaveBeenCalled();
  });
});

describe('setCurrentNamespace is called', async () => {
  let manager: TestContextsManager;

  beforeEach(async () => {
    manager = new TestContextsManager();
    await manager.setCurrentNamespace('ns1');
  });

  test('telemetry is sent', () => {
    expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('set.namespace');
  });
});

test('deleteObject sends telemetry', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  resource4DeleteObjectMock.mockReturnValue(undefined);
  await manager.update(kc);
  vi.mocked(window.showInformationMessage).mockImplementation(async (): Promise<string> => 'Yes');
  await manager.deleteObject('Resource4', 'resource-name');
  expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('delete.resource4');
});

test('applyResources sends telemetry', async () => {
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue({
    getKubeConfig: vi.fn().mockReturnValue({
      makeApiClient: vi.fn().mockReturnValue({
        patch: vi.fn(),
      } as unknown as KubernetesObjectApi),
    }),
    getNamespace: vi.fn().mockReturnValue('ns1'),
  } as unknown as KubeConfigSingleContext);
  await manager.update(kc);
  await manager.applyResources('apiVersion: v1\nkind: Namespace\nmetadata:\n  name: ns1\n');
  expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('apply.resources', {
    manifestsSize: 1,
    kinds: 'Namespace',
  });
});

describe('applyResources patch strategy', () => {
  const patchMock = vi.fn();

  async function createManager(): Promise<TestContextsManager> {
    const kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    const manager = new TestContextsManager();
    vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue({
      getKubeConfig: vi.fn().mockReturnValue({
        makeApiClient: vi.fn().mockReturnValue({
          patch: patchMock,
        } as unknown as KubernetesObjectApi),
      }),
      getNamespace: vi.fn().mockReturnValue('ns1'),
    } as unknown as KubeConfigSingleContext);
    await manager.update(kc);
    return manager;
  }

  test('a resource not provided by a CRD is patched with a strategic merge patch', async () => {
    const manager = await createManager();

    await manager.applyResources('apiVersion: v1\nkind: Resource2\nmetadata:\n  name: resource-name\n');

    expect(patchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'Resource2',
        metadata: expect.objectContaining({
          namespace: 'ns1',
          annotations: expect.objectContaining({
            'kubectl.kubernetes.io/last-applied-configuration': expect.any(String),
          }),
        }),
      }),
      undefined, // pretty
      undefined, // dryRun
      'kubernetes-dashboard',
      undefined, // force
      PatchStrategy.StrategicMergePatch,
    );
  });

  test('a resource provided by a CRD is patched with a server-side apply', async () => {
    const manager = await createManager();

    await manager.applyResources(
      'apiVersion: example.com/v1\nkind: CustomResource1\nmetadata:\n  name: resource-name\n',
    );

    expect(patchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'CustomResource1',
        metadata: expect.objectContaining({
          namespace: 'ns1',
        }),
      }),
      undefined, // pretty
      undefined, // dryRun
      'kubernetes-dashboard',
      true, // force
      PatchStrategy.ServerSideApply,
    );
  });

  test('the last-applied-configuration annotation is not added for a resource provided by a CRD', async () => {
    const manager = await createManager();

    await manager.applyResources(
      'apiVersion: example.com/v1\nkind: CustomResource1\nmetadata:\n  name: resource-name\n',
    );

    const patchedManifest = patchMock.mock.calls[0]?.[0] as KubernetesObject;
    expect(patchedManifest.metadata?.annotations).toBeUndefined();
  });

  test('explicit server-side apply on a built-in resource omits the annotation and does not force ownership', async () => {
    const manager = await createManager();

    await manager.applyResources('apiVersion: v1\nkind: Resource2\nmetadata:\n  name: resource-name\n', {
      strategy: 'server-side-apply',
    });

    expect(patchMock).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      undefined,
      'kubernetes-dashboard',
      undefined,
      PatchStrategy.ServerSideApply,
    );
    const patchedManifest = patchMock.mock.calls[0]?.[0] as KubernetesObject;
    expect(patchedManifest.metadata?.annotations).toBeUndefined();
  });

  test('explicit merge patch on a custom resource omits force and adds the last-applied annotation', async () => {
    const manager = await createManager();

    await manager.applyResources(
      'apiVersion: example.com/v1\nkind: CustomResource1\nmetadata:\n  name: resource-name\n',
      { strategy: 'merge-patch' },
    );

    expect(patchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          annotations: expect.objectContaining({
            'kubectl.kubernetes.io/last-applied-configuration': expect.any(String),
          }),
        }),
      }),
      undefined,
      undefined,
      'kubernetes-dashboard',
      undefined,
      PatchStrategy.MergePatch,
    );
  });
});

describe('applyResources collected failures', () => {
  const patchMock = vi.fn();
  let manager: TestContextsManager;

  const manifests = ['first', 'second', 'third', 'fourth', 'fifth']
    .map(name => `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${name}\n`)
    .join('---\n');

  beforeEach(async () => {
    const kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    manager = new TestContextsManager();
    vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue({
      getKubeConfig: vi.fn().mockReturnValue({
        makeApiClient: vi.fn().mockReturnValue({ patch: patchMock } as unknown as KubernetesObjectApi),
      }),
      getNamespace: vi.fn().mockReturnValue('ns1'),
    } as unknown as KubeConfigSingleContext);
    await manager.update(kc);
  });

  test('rejects with all failures in document order after attempting every patch', async () => {
    const failedStatus: V1Status = {
      kind: 'Status',
      status: 'Failure',
      code: 403,
      reason: 'Forbidden',
      message: 'first is forbidden',
    };
    const exceptionStatus: V1Status = {
      kind: 'Status',
      status: 'Failure',
      code: 404,
      reason: 'NotFound',
      message: 'third was not found',
    };
    const apiError = new ApiException(404, 'Not Found', JSON.stringify(exceptionStatus), {});
    const connectionError = new Error('connection reset');
    patchMock
      .mockResolvedValueOnce(failedStatus)
      .mockResolvedValueOnce({ kind: 'ConfigMap', metadata: { name: 'second' } })
      .mockRejectedValueOnce(apiError)
      .mockRejectedValueOnce(connectionError)
      .mockResolvedValueOnce({ kind: 'Status', status: 'Success' });

    await expect(manager.applyResources(manifests)).rejects.toMatchObject({
      name: 'AggregateError',
      message: '3 resource patch(es) failed',
      errors: [
        expect.objectContaining({
          name: 'ApiResourceError',
          message: 'patch of ConfigMap first: first is forbidden',
          statusCode: 403,
        }),
        expect.objectContaining({
          name: 'ApiResourceError',
          message: apiError.message,
          statusCode: 404,
          retryAfter: undefined,
        }),
        connectionError,
      ],
    });

    expect(patchMock.mock.calls.map(call => (call[0] as KubernetesObject).metadata?.name)).toEqual([
      'first',
      'second',
      'third',
      'fourth',
      'fifth',
    ]);
    expect(window.showNotification).toHaveBeenCalledTimes(2);
    expect(window.showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'patch of ConfigMap first', body: 'first is forbidden' }),
    );
    expect(window.showNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'patch of ConfigMap third', body: 'third was not found' }),
    );
    expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('api.error', expect.objectContaining({ code: 404 }));
    expect(telemetryLoggerMock.logUsage).toHaveBeenCalledWith('apply.resources', {
      manifestsSize: 5,
      kinds: 'ConfigMap,ConfigMap,ConfigMap,ConfigMap,ConfigMap',
    });
  });

  test('resolves when every patch succeeds, including successful Status responses', async () => {
    patchMock.mockResolvedValue({ kind: 'Status', status: 'Success' });

    await expect(manager.applyResources(manifests)).resolves.toBeUndefined();

    expect(patchMock).toHaveBeenCalledTimes(5);
    expect(window.showNotification).not.toHaveBeenCalled();
  });

  test('normalizes an unstructured API exception and continues processing', async () => {
    const error = new ApiException(500, 'Internal Server Error', 'invalid JSON', {});
    patchMock.mockRejectedValueOnce(error).mockResolvedValue({ kind: 'Status', status: 'Success' });

    await expect(manager.applyResources(manifests)).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [
        expect.objectContaining({
          name: 'ApiResourceError',
          message: error.message,
          statusCode: 500,
          retryAfter: undefined,
        }),
      ],
    });

    expect(patchMock).toHaveBeenCalledTimes(5);
  });

  test('patchResources exposes consistent server failures and original transport errors without notifications', async () => {
    const apiError = new ApiException(429, 'Too Many Requests', 'throttled', { 'retry-after': '5' });
    const connectionError = new Error('connection reset');
    patchMock
      .mockResolvedValueOnce({ kind: 'Status', status: 'Failure', code: 403, message: 'first is forbidden' })
      .mockResolvedValueOnce({ kind: 'ConfigMap', metadata: { name: 'second' } })
      .mockRejectedValueOnce(apiError)
      .mockRejectedValueOnce(connectionError)
      .mockResolvedValueOnce({ kind: 'Status', status: 'Success' });

    const failure = manager.patchResources(manifests);
    await expect(failure).rejects.toBeInstanceOf(AggregateError);
    await expect(failure).rejects.toMatchObject({
      errors: [
        expect.objectContaining({
          name: 'ApiResourceError',
          message: 'patch of ConfigMap first: first is forbidden',
          statusCode: 403,
          retryAfter: undefined,
        }),
        expect.objectContaining({
          name: 'ApiResourceError',
          message: apiError.message,
          statusCode: 429,
          retryAfter: '5',
        }),
        connectionError,
      ],
    });
    expect(patchMock).toHaveBeenCalledTimes(5);
    expect(window.showNotification).not.toHaveBeenCalled();
  });

  test('patchResources rejects invalid YAML before attempting a patch', async () => {
    const failure = manager.patchResources('metadata: [');

    await expect(failure).rejects.toThrow('Document with errors cannot be stringified');
    await expect(failure).rejects.not.toBeInstanceOf(AggregateError);
    expect(patchMock).not.toHaveBeenCalled();
    expect(window.showNotification).not.toHaveBeenCalled();
  });

  test('patchResources rejects a missing current context before attempting a patch', async () => {
    vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue(undefined);
    const failure = manager.patchResources(manifests);

    await expect(failure).rejects.toThrow('unable to get client for current context');
    await expect(failure).rejects.not.toBeInstanceOf(AggregateError);
    expect(patchMock).not.toHaveBeenCalled();
    expect(window.showNotification).not.toHaveBeenCalled();
  });
});

test('applyResources uses default strategy and field manager', async () => {
  const patchMock = vi.fn();
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue({
    getKubeConfig: vi.fn().mockReturnValue({
      makeApiClient: vi.fn().mockReturnValue({
        patch: patchMock,
      } as unknown as KubernetesObjectApi),
    }),
    getNamespace: vi.fn().mockReturnValue('ns1'),
  } as unknown as KubeConfigSingleContext);
  await manager.update(kc);
  await manager.applyResources('apiVersion: v1\nkind: Namespace\nmetadata:\n  name: ns1\n');
  expect(patchMock).toHaveBeenCalledWith(
    expect.anything(),
    undefined,
    undefined,
    'kubernetes-dashboard',
    undefined,
    PatchStrategy.StrategicMergePatch,
  );
});

test('applyResources uses custom strategy and field manager from options', async () => {
  const patchMock = vi.fn();
  const kc = new KubeConfig();
  kc.loadFromOptions(kcWithContext1asDefault);
  const manager = new TestContextsManager();
  vi.spyOn(manager, 'startMonitoring').mockImplementation(async (): Promise<void> => {});
  vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
  vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue({
    getKubeConfig: vi.fn().mockReturnValue({
      makeApiClient: vi.fn().mockReturnValue({
        patch: patchMock,
      } as unknown as KubernetesObjectApi),
    }),
    getNamespace: vi.fn().mockReturnValue('ns1'),
  } as unknown as KubeConfigSingleContext);
  await manager.update(kc);
  await manager.applyResources('apiVersion: v1\nkind: Namespace\nmetadata:\n  name: ns1\n', {
    strategy: 'merge-patch',
    fieldManager: 'custom-manager',
  });
  expect(patchMock).toHaveBeenCalledWith(
    expect.anything(),
    undefined,
    undefined,
    'custom-manager',
    undefined,
    PatchStrategy.MergePatch,
  );
});

describe('lazy informer lifecycle', () => {
  const createdLazyInformerMock = {
    onCacheUpdated: vi.fn(),
    onOffline: vi.fn(),
    onObjectDeleted: vi.fn(),
    start: vi.fn(),
    dispose: vi.fn(),
    isOffline: vi.fn().mockReturnValue(false),
  } as unknown as ResourceInformer<KubernetesObject>;

  const createdEagerInformerMock = {
    onCacheUpdated: vi.fn(),
    onOffline: vi.fn(),
    onObjectDeleted: vi.fn(),
    start: vi.fn(),
    dispose: vi.fn(),
    isOffline: vi.fn().mockReturnValue(false),
  } as unknown as ResourceInformer<KubernetesObject>;

  class LazyTestContextsManager extends ContextsManager {
    constructor() {
      super();
      this.telemetryLogger = telemetryLoggerMock;
    }
    override getResourceFactories(): ResourceFactory[] {
      return [
        new ResourceFactoryBase({
          kind: 'EagerResource',
          resource: 'eager-resource',
        })
          .setEagerStart()
          .setPermissions({
            isNamespaced: true,
            permissionsRequests: [{ group: '*', resource: '*', verb: 'watch' }],
          })
          .setInformer({
            createInformer: (): ResourceInformer<KubernetesObject> => createdEagerInformerMock,
          }),
        new ResourceFactoryBase({
          kind: 'LazyResource',
          resource: 'lazy-resource',
        })
          .setPermissions({
            isNamespaced: true,
            permissionsRequests: [{ group: '*', resource: '*', verb: 'watch' }],
          })
          .setInformer({
            createInformer: (): ResourceInformer<KubernetesObject> => createdLazyInformerMock,
          }),
      ];
    }

    public override async startMonitoring(
      config: KubeConfigSingleContext,
      contextName: string,
      options?: ConnectOptions,
    ): Promise<void> {
      return super.startMonitoring(config, contextName, options);
    }

    public override stopMonitoring(contextName: string): void {
      return super.stopMonitoring(contextName);
    }
  }

  let manager: LazyTestContextsManager;
  let kc: KubeConfig;
  let kcSingle: KubeConfigSingleContext;

  function grantPermissions(): void {
    const healthCheckCallback = vi.mocked(ContextHealthChecker.prototype.onReachable).mock.calls[0][0];
    healthCheckCallback!({
      kubeConfig: kcSingle,
      contextName: 'context1',
      checking: false,
      reachable: true,
    });
    const permissionCallback = vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mock.calls[1][0];
    permissionCallback!({
      kubeConfig: kcSingle,
      resources: ['eager-resource', 'lazy-resource'],
      permitted: true,
      attrs: {},
    });
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    ContextHealthChecker.prototype.onStateChange = vi.fn();
    ContextHealthChecker.prototype.onReachable = vi.fn();
    ContextPermissionsChecker.prototype.onPermissionResult = vi.fn();
    kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    kcSingle = new KubeConfigSingleContext(kc, context1);
    manager = new LazyTestContextsManager();
    vi.spyOn(manager, 'stopMonitoring').mockImplementation((): void => {});
    const cacheMock = { list: vi.fn().mockReturnValue([]), get: vi.fn() } as ObjectCache<KubernetesObject>;
    vi.mocked(createdEagerInformerMock.start).mockReturnValue(cacheMock);
    vi.mocked(createdLazyInformerMock.start).mockReturnValue(cacheMock);
    await manager.startMonitoring(kcSingle, 'context1');
    grantPermissions();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('eager informer starts immediately on permission grant', () => {
    expect(createdEagerInformerMock.start).toHaveBeenCalledOnce();
  });

  test('lazy informer does not start on permission grant', () => {
    expect(createdLazyInformerMock.start).not.toHaveBeenCalled();
  });

  test('subscribeToResource starts lazy informer', () => {
    manager.subscribeToResource('context1', 'lazy-resource', 'sub1');
    expect(createdLazyInformerMock.start).toHaveBeenCalledOnce();
  });

  test('subscribeToResource does not duplicate informer on repeated calls', () => {
    manager.subscribeToResource('context1', 'lazy-resource', 'sub1');
    manager.subscribeToResource('context1', 'lazy-resource', 'sub2');
    expect(createdLazyInformerMock.start).toHaveBeenCalledOnce();
  });

  test('unsubscribeFromResource with remaining subscribers does not schedule stop', () => {
    manager.subscribeToResource('context1', 'lazy-resource', 'sub1');
    manager.subscribeToResource('context1', 'lazy-resource', 'sub2');
    manager.unsubscribeFromResource('context1', 'lazy-resource', 'sub1');
    vi.advanceTimersByTime(30_000);
    expect(createdLazyInformerMock.dispose).not.toHaveBeenCalled();
  });

  test('unsubscribeFromResource with no remaining subscribers schedules grace-period stop', () => {
    manager.subscribeToResource('context1', 'lazy-resource', 'sub1');
    manager.unsubscribeFromResource('context1', 'lazy-resource', 'sub1');
    expect(createdLazyInformerMock.dispose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    expect(createdLazyInformerMock.dispose).toHaveBeenCalledOnce();
  });

  test('re-subscribing before grace period cancels the stop', () => {
    manager.subscribeToResource('context1', 'lazy-resource', 'sub1');
    manager.unsubscribeFromResource('context1', 'lazy-resource', 'sub1');
    vi.advanceTimersByTime(15_000);
    manager.subscribeToResource('context1', 'lazy-resource', 'sub2');
    vi.advanceTimersByTime(30_000);
    expect(createdLazyInformerMock.dispose).not.toHaveBeenCalled();
  });

  test('subscribeToResource without granted permission does not start informer', () => {
    manager.subscribeToResource('context1', 'nonexistent-resource', 'sub1');
    expect(createdLazyInformerMock.start).not.toHaveBeenCalled();
  });

  test('unsubscribeFromResource does not schedule stop for eager resources', () => {
    manager.subscribeToResource('context1', 'eager-resource', 'sub1');
    manager.unsubscribeFromResource('context1', 'eager-resource', 'sub1');
    vi.advanceTimersByTime(30_000);
    expect(createdEagerInformerMock.dispose).not.toHaveBeenCalled();
  });

  test('lazy informer restarts after namespace change when subscribers exist', async () => {
    // Subscribe to lazy resource — starts the informer
    manager.subscribeToResource('context1', 'lazy-resource', 'sub1');
    expect(createdLazyInformerMock.start).toHaveBeenCalledOnce();
    vi.mocked(createdLazyInformerMock.start).mockClear();

    // Restore real stopMonitoring so the restart correctly disposes old informers
    vi.mocked(manager.stopMonitoring).mockRestore();

    // Simulate namespace change: startMonitoring is called again for the same context
    await manager.startMonitoring(kcSingle, 'context1');

    // Grant permissions for the new monitoring cycle (second health + permission callbacks)
    const healthCheckCallback = vi.mocked(ContextHealthChecker.prototype.onReachable).mock.calls[1]![0];
    healthCheckCallback!({
      kubeConfig: kcSingle,
      contextName: 'context1',
      checking: false,
      reachable: true,
    });
    const permissionCallback = vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mock.calls[3]![0];
    permissionCallback!({
      kubeConfig: kcSingle,
      resources: ['eager-resource', 'lazy-resource'],
      permitted: true,
      attrs: {},
    });

    // The lazy informer must restart because 'sub1' is still subscribed
    expect(createdLazyInformerMock.start).toHaveBeenCalledOnce();
  });

  test('lazy informer does not restart after namespace change when no subscribers exist', async () => {
    // No subscription to lazy resource
    vi.mocked(manager.stopMonitoring).mockRestore();

    await manager.startMonitoring(kcSingle, 'context1');

    const healthCheckCallback = vi.mocked(ContextHealthChecker.prototype.onReachable).mock.calls[1]![0];
    healthCheckCallback!({
      kubeConfig: kcSingle,
      contextName: 'context1',
      checking: false,
      reachable: true,
    });
    const permissionCallback = vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mock.calls[3]![0];
    permissionCallback!({
      kubeConfig: kcSingle,
      resources: ['eager-resource', 'lazy-resource'],
      permitted: true,
      attrs: {},
    });

    expect(createdLazyInformerMock.start).not.toHaveBeenCalled();
  });
});

describe('discovered resource subscriptions', () => {
  const resourceName = 'widgets.example.com';
  const contextName = 'context1';
  let manager: TestContextsManager;
  let config: KubeConfigSingleContext;
  class DiscoveryTestManager extends TestContextsManager {
    override getResourceFactories(): ResourceFactory[] {
      return [];
    }
  }
  let factory: CustomResourceFactory;
  const createInformer = vi.fn();

  async function connect(options?: ConnectOptions): Promise<void> {
    await manager.startMonitoring(config, contextName, options);
    const reachable = vi.mocked(ContextHealthChecker.prototype.onReachable).mock.lastCall![0];
    await reachable({ contextName, kubeConfig: config, reachable: true, checking: false });
  }

  function permissionResult(): (permitted: boolean) => void {
    const result = vi.mocked(ContextPermissionsChecker.prototype.onPermissionResult).mock.lastCall![0];
    return permitted => result({ resources: [resourceName], kubeConfig: config, attrs: {}, permitted });
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    manager = new DiscoveryTestManager();
    const kc = new KubeConfig();
    kc.loadFromOptions(kcWithContext1asDefault);
    config = new KubeConfigSingleContext(kc, context1);
    ContextHealthChecker.prototype.onStateChange = vi.fn();
    ContextHealthChecker.prototype.onReachable = vi.fn();
    ContextPermissionsChecker.prototype.onPermissionResult = vi.fn();
    createInformer.mockReturnValue(createdResource1InformerMock);
    factory = {
      createInformer,
      permissionRequest: () => ({
        attrs: { verb: 'watch', group: 'example.com', resource: 'widgets', namespace: 'ns1' },
        resources: [resourceName],
        additionalVerbs: ['list'],
      }),
    } as unknown as CustomResourceFactory;
    vi.spyOn(CustomResourceFactory, 'resolve').mockResolvedValue(factory);
    await connect();
  });

  afterEach(() => {
    manager.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  test('shares the watch, delivers changes to the remaining consumer, and releases the cache after the grace period', async () => {
    const items = [{ metadata: { name: 'widget' } }];
    vi.mocked(createdResource1InformerMock.start).mockReturnValue({ list: () => items, get: vi.fn() });
    manager.subscribeToResource(contextName, resourceName, 'one');
    manager.subscribeToResource(contextName, resourceName, 'two');
    await vi.advanceTimersByTimeAsync(0);
    expect(CustomResourceFactory.resolve).toHaveBeenCalledOnce();
    expect(ContextPermissionsChecker).toHaveBeenLastCalledWith(config, contextName, factory.permissionRequest('ns1'));
    permissionResult()(true);
    expect(createInformer).toHaveBeenCalledExactlyOnceWith(config);
    manager.unsubscribeFromResource(contextName, resourceName, 'one');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(createdResource1InformerMock.dispose).not.toHaveBeenCalled();
    const listener = vi.fn();
    manager.onResourceUpdated(listener);
    vi.mocked(createdResource1InformerMock.onCacheUpdated).mock.lastCall![0]({
      kubeconfig: config,
      resourceName,
      countChanged: false,
    });
    expect(listener).toHaveBeenCalledExactlyOnceWith({ contextName, resourceName });
    expect(manager.getResources(resourceName, contextName)).toBe(items);
    manager.unsubscribeFromResource(contextName, resourceName, 'two');
    await vi.advanceTimersByTimeAsync(29_999);
    expect(createdResource1InformerMock.dispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(createdResource1InformerMock.dispose).toHaveBeenCalledOnce();
    expect(manager.getResources(resourceName, contextName)).toEqual([]);
  });

  test('checks discovery and permissions again on reconnect and honors denial', async () => {
    manager.subscribeToResource(contextName, resourceName, 'one');
    await vi.advanceTimersByTimeAsync(0);
    permissionResult()(false);
    expect(createInformer).not.toHaveBeenCalled();
    await connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(CustomResourceFactory.resolve).toHaveBeenCalledTimes(2);
    const checkerRequests = vi
      .mocked(ContextPermissionsChecker)
      .mock.calls.filter(([, , req]) => req.resources.includes(resourceName));
    expect(checkerRequests).toHaveLength(2);
    permissionResult()(true);
    expect(createInformer).toHaveBeenCalledExactlyOnceWith(config);
  });

  test('publishes a missing resource status for its context and clears it when monitoring restarts', async () => {
    vi.mocked(CustomResourceFactory.resolve).mockResolvedValueOnce('resource-not-found');
    const dispatcher = new UpdateResourceDispatcher(manager);
    const options = { contextName, resourceName };
    const otherContext = { contextName: 'context2', resourceName };
    const snapshots = vi.fn();
    manager.onResourceUpdated(() => snapshots(dispatcher.getData([options, otherContext])));

    manager.subscribeToResource(contextName, resourceName, 'one');
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots).toHaveBeenCalledExactlyOnceWith({
      resources: [
        { ...options, items: [], status: 'resource-not-found' },
        { ...otherContext, items: [] },
      ],
    });
    expect(ContextPermissionsChecker).not.toHaveBeenCalled();

    await connect();
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots).toHaveBeenLastCalledWith({
      resources: [
        { ...options, items: [] },
        { ...otherContext, items: [] },
      ],
    });
    permissionResult()(true);
    expect(createInformer).toHaveBeenCalledExactlyOnceWith(config);
  });

  test.each([
    { registration: 'same subscriber', subscriptionId: 'remaining' },
    { registration: 'separate subscriber', subscriptionId: 'returning' },
  ])('retries a confirmed miss from the $registration while another listener remains', async ({ subscriptionId }) => {
    vi.mocked(CustomResourceFactory.resolve).mockResolvedValueOnce('resource-not-found');
    manager.subscribeToResource(contextName, resourceName, 'first');
    manager.subscribeToResource(contextName, resourceName, 'remaining');
    await vi.advanceTimersByTimeAsync(0);
    expect(manager.getResourceUpdateStatus(resourceName, contextName)).toBe('resource-not-found');

    manager.unsubscribeFromResource(contextName, resourceName, 'first');
    const onUpdate = vi.fn();
    manager.onResourceUpdated(onUpdate);
    manager.subscribeToResource(contextName, resourceName, subscriptionId);
    expect(CustomResourceFactory.resolve).toHaveBeenCalledTimes(2);
    manager.subscribeToResource(contextName, resourceName, 'another');
    await vi.advanceTimersByTimeAsync(0);

    expect(CustomResourceFactory.resolve).toHaveBeenCalledTimes(2);
    expect(manager.getResourceUpdateStatus(resourceName, contextName)).toBeUndefined();
    expect(onUpdate).toHaveBeenCalledExactlyOnceWith({ contextName, resourceName });
    expect(ContextPermissionsChecker).toHaveBeenCalledOnce();
    permissionResult()(true);
    expect(createInformer).toHaveBeenCalledExactlyOnceWith(config);
  });

  test('a new subscriber retries after discovery fails', async () => {
    vi.mocked(CustomResourceFactory.resolve).mockRejectedValueOnce(new Error('temporary discovery error'));
    manager.subscribeToResource(contextName, resourceName, 'one');
    await vi.advanceTimersByTimeAsync(0);
    expect(manager.getResourceUpdateStatus(resourceName, contextName)).toBeUndefined();

    manager.subscribeToResource(contextName, resourceName, 'two');
    await vi.advanceTimersByTimeAsync(0);
    expect(CustomResourceFactory.resolve).toHaveBeenCalledTimes(2);
    permissionResult()(true);
    expect(createInformer).toHaveBeenCalledExactlyOnceWith(config);
  });

  test('a failed permission checker is disposed and a new subscriber retries authorization', async () => {
    vi.mocked(ContextPermissionsChecker.prototype.start).mockRejectedValueOnce(new Error('temporary API error'));
    manager.subscribeToResource(contextName, resourceName, 'one');
    await vi.advanceTimersByTimeAsync(0);
    expect(ContextPermissionsChecker.prototype.dispose).toHaveBeenCalledOnce();

    manager.subscribeToResource(contextName, resourceName, 'two');
    await vi.advanceTimersByTimeAsync(0);
    expect(ContextPermissionsChecker.prototype.start).toHaveBeenCalledTimes(2);
    permissionResult()(true);
    expect(createInformer).toHaveBeenCalledExactlyOnceWith(config);
  });

  test('a late discovery failure preserves the replacement watch', async () => {
    let rejectDiscovery!: (error: Error) => void;
    const pending = new Promise<CustomResourceFactory>((_resolve, reject) => {
      rejectDiscovery = reject;
    });
    vi.mocked(CustomResourceFactory.resolve).mockReturnValueOnce(pending);
    manager.subscribeToResource(contextName, resourceName, 'one');
    manager.unsubscribeFromResource(contextName, resourceName, 'one');
    manager.subscribeToResource(contextName, resourceName, 'two');
    await vi.advanceTimersByTimeAsync(0);
    const grantReplacement = permissionResult();

    rejectDiscovery(new Error('obsolete discovery failed'));
    await vi.advanceTimersByTimeAsync(0);
    grantReplacement(true);
    expect(createInformer).toHaveBeenCalledExactlyOnceWith(config);
  });

  test.each([
    { name: 'context replacement', replace: (): Promise<void> => connect() },
    {
      name: 'last disposal',
      replace: async (): Promise<void> => {
        manager.unsubscribeFromResource(contextName, resourceName, 'one');
        manager.subscribeToResource(contextName, resourceName, 'two');
      },
    },
  ])('ignores old discovery after $name even if the target is subscribed again', async ({ replace }) => {
    let resolveDiscovery!: (value: CustomResourceFactory) => void;
    const pending = new Promise<CustomResourceFactory>(resolve => {
      resolveDiscovery = resolve;
    });
    vi.mocked(CustomResourceFactory.resolve).mockReturnValueOnce(pending);
    manager.subscribeToResource(contextName, resourceName, 'one');
    await replace();
    await vi.advanceTimersByTimeAsync(0);
    const checkCount = vi.mocked(ContextPermissionsChecker).mock.calls.length;
    resolveDiscovery(factory);
    await vi.advanceTimersByTimeAsync(0);
    expect(ContextPermissionsChecker).toHaveBeenCalledTimes(checkCount);
    expect(createInformer).not.toHaveBeenCalled();
  });

  test('discards a late missing result after the last subscriber leaves', async () => {
    let resolveDiscovery!: (value: 'resource-not-found') => void;
    const pending = new Promise<'resource-not-found'>(resolve => {
      resolveDiscovery = resolve;
    });
    vi.mocked(CustomResourceFactory.resolve).mockReturnValueOnce(pending);
    const listener = vi.fn();
    manager.onResourceUpdated(listener);
    manager.subscribeToResource(contextName, resourceName, 'one');
    manager.unsubscribeFromResource(contextName, resourceName, 'one');

    resolveDiscovery('resource-not-found');
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).not.toHaveBeenCalled();
    expect(manager.getResourceUpdateStatus(resourceName, contextName)).toBeUndefined();
  });

  test('last disposal invalidates a pending permission decision', async () => {
    manager.subscribeToResource(contextName, resourceName, 'one');
    await vi.advanceTimersByTimeAsync(0);
    const grant = permissionResult();
    manager.unsubscribeFromResource(contextName, resourceName, 'one');
    grant(true);
    expect(createInformer).not.toHaveBeenCalled();
  });

  test('respects the resources selected on connect', async () => {
    await connect({ resources: ['pods'] });
    manager.subscribeToResource(contextName, resourceName, 'one');
    expect(CustomResourceFactory.resolve).not.toHaveBeenCalled();
  });
});

describe('getApiResources', () => {
  let manager: TestContextsManager;

  function mockHttpsRequest(respond: (res: EventEmitter, req: EventEmitter) => void): void {
    vi.spyOn(https, 'request').mockImplementation((...args: unknown[]) => {
      const cb = args[args.length - 1] as (res: unknown) => void;
      const res = new EventEmitter();
      const req = new EventEmitter();
      Object.assign(req, { end: vi.fn() });
      cb(res);
      respond(res, req);
      return req as unknown as ReturnType<typeof https.request>;
    });
  }

  beforeEach(() => {
    manager = new TestContextsManager();
    const context = { name: 'ctx', cluster: 'c', user: 'u' };
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromOptions({
      clusters: [{ name: 'c', server: 'https://localhost:6443' }],
      users: [{ name: 'u' }],
      contexts: [context],
      currentContext: 'ctx',
    });
    const singleContext = new KubeConfigSingleContext(kubeConfig, context);
    vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue(singleContext);
  });

  test('throws when there is no current cluster', async () => {
    const context = { name: 'ctx', cluster: 'missing', user: 'u' };
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromOptions({
      clusters: [],
      users: [{ name: 'u' }],
      contexts: [context],
      currentContext: 'ctx',
    });
    const singleContext = new KubeConfigSingleContext(kubeConfig, context);
    vi.spyOn(ContextsManager.prototype, 'currentContext', 'get').mockReturnValue(singleContext);

    await expect(manager.getApiResources('v1')).rejects.toThrow('no current cluster');
  });

  test('resolves with parsed resources on successful response', async () => {
    const payload = { apiVersion: 'v1', kind: 'APIResourceList', resources: [] };
    mockHttpsRequest(res => {
      Object.assign(res, { statusCode: 200 });
      res.emit('data', JSON.stringify(payload));
      res.emit('end');
    });

    const result = await manager.getApiResources('apps/v1');
    expect(result).toEqual(payload);
  });

  test('uses /api/ path for core v1 groupVersion', async () => {
    const payload = { apiVersion: 'v1', kind: 'APIResourceList', resources: [] };
    mockHttpsRequest(res => {
      Object.assign(res, { statusCode: 200 });
      res.emit('data', JSON.stringify(payload));
      res.emit('end');
    });

    await manager.getApiResources('v1');
    const url = vi.mocked(https.request).mock.calls[0]![0] as URL;
    expect(url.pathname).toBe('/api/v1');
  });

  test('uses /apis/ path for named group groupVersion', async () => {
    const payload = { apiVersion: 'v1', kind: 'APIResourceList', resources: [] };
    mockHttpsRequest(res => {
      Object.assign(res, { statusCode: 200 });
      res.emit('data', JSON.stringify(payload));
      res.emit('end');
    });

    await manager.getApiResources('apps/v1');
    const url = vi.mocked(https.request).mock.calls[0]![0] as URL;
    expect(url.pathname).toBe('/apis/apps/v1');
  });

  test('rejects with ApiResourceError on non-2xx response', async () => {
    mockHttpsRequest(res => {
      Object.assign(res, { statusCode: 403, statusMessage: 'Forbidden', headers: {} });
      res.emit('end');
    });

    const err: ApiResourceError = (await manager
      .getApiResources('apps/v1')
      .catch((e: unknown) => e)) as ApiResourceError;
    expect(err).toBeInstanceOf(ApiResourceError);
    expect(err.message).toBe('Failed to get API resources for apps/v1: 403 Forbidden');
    expect(err.statusCode).toBe(403);
    expect(err.retryAfter).toBeUndefined();
  });

  test('exposes Retry-After header on 429 response', async () => {
    mockHttpsRequest(res => {
      Object.assign(res, {
        statusCode: 429,
        statusMessage: 'Too Many Requests',
        headers: { 'retry-after': '5' },
      });
      res.emit('end');
    });

    const err: ApiResourceError = (await manager
      .getApiResources('apps/v1')
      .catch((e: unknown) => e)) as ApiResourceError;
    expect(err).toBeInstanceOf(ApiResourceError);
    expect(err.statusCode).toBe(429);
    expect(err.retryAfter).toBe('5');
  });

  test('rejects when the request emits an error', async () => {
    mockHttpsRequest((_res, req) => {
      req.emit('error', new Error('ECONNREFUSED'));
    });

    await expect(manager.getApiResources('apps/v1')).rejects.toThrow('ECONNREFUSED');
  });

  test('rejects with parse error when response body is invalid JSON', async () => {
    mockHttpsRequest(res => {
      Object.assign(res, { statusCode: 200 });
      res.emit('data', 'not-json');
      res.emit('end');
    });

    await expect(manager.getApiResources('apps/v1')).rejects.toThrow('Failed to parse API resources response');
  });

  test('rejects when the response stream emits an error', async () => {
    mockHttpsRequest(res => {
      Object.assign(res, { statusCode: 200 });
      res.emit('error', new Error('connection reset'));
    });

    await expect(manager.getApiResources('apps/v1')).rejects.toThrow('connection reset');
  });

  test('sets timeout on the request', async () => {
    const payload = { apiVersion: 'v1', kind: 'APIResourceList', resources: [] };
    mockHttpsRequest(res => {
      Object.assign(res, { statusCode: 200 });
      res.emit('data', JSON.stringify(payload));
      res.emit('end');
    });

    await manager.getApiResources('apps/v1');
    const opts = vi.mocked(https.request).mock.calls[0]![1] as https.RequestOptions;
    expect(opts.timeout).toBe(ContextsManager.DEFAULT_TIMEOUT_MS);
  });

  test('uses custom timeout when provided', async () => {
    const payload = { apiVersion: 'v1', kind: 'APIResourceList', resources: [] };
    mockHttpsRequest(res => {
      Object.assign(res, { statusCode: 200 });
      res.emit('data', JSON.stringify(payload));
      res.emit('end');
    });

    await manager.getApiResources('apps/v1', { timeoutMs: 5_000 });
    const opts = vi.mocked(https.request).mock.calls[0]![1] as https.RequestOptions;
    expect(opts.timeout).toBe(5_000);
  });

  test('destroys request on timeout', async () => {
    vi.spyOn(https, 'request').mockImplementation((...args: unknown[]) => {
      const cb = args[args.length - 1] as (res: unknown) => void;
      const res = new EventEmitter();
      const req = new EventEmitter();
      Object.assign(req, {
        end: () => {
          req.emit('timeout');
        },
        destroy: (err: Error) => {
          req.emit('error', err);
        },
      });
      cb(res);
      return req as unknown as ReturnType<typeof https.request>;
    });

    await expect(manager.getApiResources('apps/v1')).rejects.toThrow('Timed out getting API resources for apps/v1');
  });
});
