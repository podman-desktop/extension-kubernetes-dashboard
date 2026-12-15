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

import type { RpcExtension } from '@kubernetes-dashboard/rpc';
import { beforeEach, expect, test, vi } from 'vitest';
import { PodTerminalService } from '/@/pod-terminal/pod-terminal-service';
import { DEFAULT_SHELL_COMMAND, SHELL_ANNOTATION } from '/@/pod-terminal/shell-command';
import type { ContextsManager } from './contexts-manager';
import { PodTerminalsApiImpl } from './pod-terminals-api-impl';

vi.mock(import('/@/pod-terminal/pod-terminal-service'));

const getResourceDetails = vi.fn();
const getKubeConfig = vi.fn();
const contextsManager = { currentContext: { getKubeConfig }, getResourceDetails } as unknown as ContextsManager;
const rpcExtension = {} as RpcExtension;

beforeEach(() => {
  vi.resetAllMocks();
  getKubeConfig.mockReturnValue({ currentContext: 'ctx1' });
});

test('uses the shell annotation of the cached pod', async () => {
  getResourceDetails.mockReturnValue({
    metadata: { annotations: { [`${SHELL_ANNOTATION}.sidecar`]: '/bin/ash' } },
  });
  const api = new PodTerminalsApiImpl(contextsManager, rpcExtension);
  await api.startTerminal('pod1', 'ns1', 'sidecar');
  expect(getResourceDetails).toHaveBeenCalledWith('ctx1', 'pods', 'pod1', 'ns1');
  expect(vi.mocked(PodTerminalService.prototype.startTerminal).mock.calls[0][0]).toEqual(['/bin/ash']);
});

test('uses the default shell when the pod is not in the cache', async () => {
  getResourceDetails.mockReturnValue(undefined);
  const api = new PodTerminalsApiImpl(contextsManager, rpcExtension);
  await api.startTerminal('pod1', 'ns1', 'main');
  expect(vi.mocked(PodTerminalService.prototype.startTerminal).mock.calls[0][0]).toEqual(DEFAULT_SHELL_COMMAND);
});
