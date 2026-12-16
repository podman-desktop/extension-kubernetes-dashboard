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

import { Exec } from '@kubernetes/client-node';
import type { RpcExtension } from '@kubernetes-dashboard/rpc';
import { beforeEach, expect, test, vi } from 'vitest';
import type { KubeConfigSingleContext } from '/@/types/kubeconfig-single-context';
import { PodTerminalService } from './pod-terminal-service';

vi.mock(import('@kubernetes/client-node'));

const context = { getKubeConfig: vi.fn() } as unknown as KubeConfigSingleContext;
const rpcExtension = {} as RpcExtension;
const onClose = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(Exec.prototype.exec).mockResolvedValue({ on: vi.fn() } as never);
});

test('runs the given command in the container', async () => {
  const service = new PodTerminalService(context, rpcExtension, 'pod1', 'ns1', 'sidecar');
  await service.startTerminal(['/bin/ash'], onClose);
  expect(vi.mocked(Exec.prototype.exec).mock.calls[0][3]).toEqual(['/bin/ash']);
});
