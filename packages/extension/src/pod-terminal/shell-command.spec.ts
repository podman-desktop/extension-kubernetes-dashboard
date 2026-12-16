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
import { expect, test } from 'vitest';
import { DEFAULT_SHELL_COMMAND, parseCommand, resolveShellCommand, SHELL_ANNOTATION } from './shell-command';

test('no annotation keeps the default bash/sh command', () => {
  expect(resolveShellCommand(undefined, 'main')).toEqual(DEFAULT_SHELL_COMMAND);
  expect(resolveShellCommand({}, 'main')).toEqual(DEFAULT_SHELL_COMMAND);
});

test('pod-wide annotation applies to every container', () => {
  const annotations = { [SHELL_ANNOTATION]: 'zsh' };
  expect(resolveShellCommand(annotations, 'main')).toEqual(['zsh']);
  expect(resolveShellCommand(annotations, 'other')).toEqual(['zsh']);
});

test('container-specific annotation wins over the pod-wide one', () => {
  const annotations = { [SHELL_ANNOTATION]: 'zsh', [`${SHELL_ANNOTATION}.sidecar`]: '/bin/ash' };
  expect(resolveShellCommand(annotations, 'sidecar')).toEqual(['/bin/ash']);
  expect(resolveShellCommand(annotations, 'main')).toEqual(['zsh']);
});

test('value is split into command and arguments', () => {
  expect(parseCommand('psql -U myuser')).toEqual(['psql', '-U', 'myuser']);
  expect(parseCommand('  zsh  ')).toEqual(['zsh']);
  expect(parseCommand('bash -c "echo hi"')).toEqual(['bash', '-c', 'echo hi']);
  expect(parseCommand(`psql -c ''`)).toEqual(['psql', '-c', '']);
});

test('empty value falls back to the default command', () => {
  expect(resolveShellCommand({ [SHELL_ANNOTATION]: '   ' }, 'main')).toEqual(DEFAULT_SHELL_COMMAND);
});

test('unclosed quote throws', () => {
  expect(() => parseCommand('bash -c "oops')).toThrow('unclosed quote');
});
test('empty quoted executable falls back to the default command', () => {
  expect(resolveShellCommand({ [SHELL_ANNOTATION]: '""' }, 'main')).toEqual(DEFAULT_SHELL_COMMAND);
});

test('backslash escapes a double quote inside double quotes', () => {
  expect(parseCommand('bash -c "echo \\"hello world\\""')).toEqual(['bash', '-c', 'echo "hello world"']);
});

test('backslash outside quotes escapes the next character', () => {
  expect(parseCommand('echo a\\ b')).toEqual(['echo', 'a b']);
});

test('backslash is kept as-is inside single quotes', () => {
  expect(parseCommand(`echo 'a\\b'`)).toEqual(['echo', 'a\\b']);
});

test('trailing backslash throws', () => {
  expect(() => parseCommand('bash \\')).toThrow('trailing backslash');
});

test('invalid annotation falls back to the default command', () => {
  expect(resolveShellCommand({ [SHELL_ANNOTATION]: 'bash -c "oops' }, 'main')).toEqual(DEFAULT_SHELL_COMMAND);
});
