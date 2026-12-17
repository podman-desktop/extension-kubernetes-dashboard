<script lang="ts">
import { getContext, onDestroy, onMount } from 'svelte';
import type * as Monaco from 'monaco-editor';
import type { HTMLAttributes } from 'svelte/elements';
import { MonacoManager } from './monaco';
import { API_SYSTEM } from '@kubernetes-dashboard/channels';
import { Remote } from '/@/remote/remote';

interface Props extends HTMLAttributes<HTMLElement> {
  content: string;
  language?: string;
  readOnly?: boolean;
  noMinimap?: boolean;
  onChange?: (content: string) => void;
}

let {
  content = $bindable(),
  language = 'json',
  readOnly = true,
  onChange,
  noMinimap,
  class: className,
  ...restProps
}: Props = $props();

let destroyed = false;
let editorInstance: Monaco.editor.IStandaloneCodeEditor;
let editorContainer: HTMLElement;
const remote = getContext<Remote>(Remote);
const systemApi = remote.getProxy(API_SYSTEM);

onMount(async () => {
  const monaco = await MonacoManager.getMonaco();

  if (destroyed) {
    return;
  }

  const fontSize = await systemApi.getEditorFontSize().catch(() => 10);

  if (destroyed) {
    return;
  }

  editorInstance = monaco.editor.create(editorContainer, {
    value: content,
    language: language,
    automaticLayout: true,
    scrollBeyondLastLine: false,
    readOnly: readOnly,
    fontSize,
    theme: MonacoManager.getThemeName(),
    minimap: {
      enabled: !noMinimap,
    },
  });

  editorInstance.onDidChangeModelContent(() => {
    content = editorInstance.getValue();
    onChange?.(content);
  });
});

onDestroy(() => {
  destroyed = true;
  editorInstance?.dispose();
});

$effect(() => {
  if (!readOnly) return;
  content;
  editorInstance?.getModel()?.setValue(content);
});
</script>

<div class="h-full {className}" {...restProps} bind:this={editorContainer}></div>
