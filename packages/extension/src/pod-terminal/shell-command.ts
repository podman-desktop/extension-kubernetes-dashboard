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
export const SHELL_ANNOTATION = 'kubernetes-dashboard.podman-desktop.io/shell';

export const DEFAULT_SHELL_COMMAND: string[] = [
  '/bin/sh',
  '-c',
  'if command -v bash >/dev/null 2>&1; then bash; else sh; fi',
];

// The container-specific annotation (shell.<container>) wins over the pod-wide one (shell).
export function getShellAnnotation(
  annotations: Record<string, string> | undefined,
  containerName: string,
): string | undefined {
  return annotations?.[`${SHELL_ANNOTATION}.${containerName}`] ?? annotations?.[SHELL_ANNOTATION];
}

// Splits a command line into arguments, like a shell does:
// - spaces separate arguments
// - single quotes keep everything inside as-is
// - double quotes group words; inside them, \" and \\ are escapes
// - outside quotes, a backslash escapes the next character
interface ParseState {
  args: string[];
  current: string;
  inArg: boolean;
  quote: string | undefined;
  escaped: boolean;
}

function endArg(state: ParseState): void {
  if (state.inArg) {
    state.args.push(state.current);
    state.current = '';
    state.inArg = false;
  }
}

function readEscaped(state: ParseState, char: string): void {
  if (state.quote === '"' && char !== '"' && char !== '\\') {
    state.current += '\\';
  }
  state.current += char;
  state.escaped = false;
}

function readQuoted(state: ParseState, char: string): void {
  if (char === state.quote) {
    state.quote = undefined;
  } else {
    state.current += char;
  }
}

function readUnquoted(state: ParseState, char: string): void {
  if (char === '"' || char === `'`) {
    state.quote = char;
    state.inArg = true;
  } else if (char.trim() === '') {
    endArg(state);
  } else {
    state.current += char;
    state.inArg = true;
  }
}

export function parseCommand(value: string): string[] {
  const state: ParseState = { args: [], current: '', inArg: false, quote: undefined, escaped: false };
  for (const char of value) {
    if (state.escaped) {
      readEscaped(state, char);
    } else if (char === '\\' && state.quote !== `'`) {
      state.escaped = true;
      state.inArg = true;
    } else if (state.quote) {
      readQuoted(state, char);
    } else {
      readUnquoted(state, char);
    }
  }
  if (state.escaped) {
    throw new Error(`trailing backslash in shell annotation: ${value}`);
  }
  if (state.quote) {
    throw new Error(`unclosed quote in shell annotation: ${value}`);
  }
  endArg(state);
  return state.args;
}

export function resolveShellCommand(annotations: Record<string, string> | undefined, containerName: string): string[] {
  const value = getShellAnnotation(annotations, containerName);
  if (value === undefined) {
    return DEFAULT_SHELL_COMMAND;
  }
  try {
    const command = parseCommand(value);
    return command.length > 0 && command[0] !== '' ? command : DEFAULT_SHELL_COMMAND;
  } catch (err: unknown) {
    console.warn(`invalid shell annotation, using the default shell: ${String(err)}`);
    return DEFAULT_SHELL_COMMAND;
  }
}
