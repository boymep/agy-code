<script lang="ts">
  import {
    buildElicitationContent,
    buildElicitationFields,
    createInitialDraft,
    isElicitationComplete,
    type ElicitationDraft,
    type ElicitationField,
  } from "../../../src/elicitation";
  import type {
    ElicitationAction,
    ElicitationPrompt,
  } from "../../../src/types";

  interface Props {
    prompt: ElicitationPrompt;
    onResolve: (
      requestId: string,
      action: ElicitationAction,
      content?: Record<string, unknown>,
    ) => void;
  }

  let { prompt, onResolve }: Props = $props();

  let fields = $derived(buildElicitationFields(prompt.requestedSchema));
  let draft = $state<ElicitationDraft>(createInitialDraft([]));
  let canSubmit = $derived(isElicitationComplete(fields, draft));

  $effect.pre(() => {
    draft = createInitialDraft(fields);
  });

  function headingText(): string {
    const trimmed = prompt.message.trim();
    if (trimmed) {
      return trimmed;
    }
    return "Agent question";
  }

  function isSingleSelected(key: string, value: string): boolean {
    return draft.single[key] === value;
  }

  function toggleSingle(key: string, value: string): void {
    if (draft.single[key] === value) {
      draft.single[key] = "";
      return;
    }
    draft.single[key] = value;
  }

  function isMultiSelected(key: string, value: string): boolean {
    const list = draft.multi[key];
    if (!list) {
      return false;
    }
    return list.includes(value);
  }

  function toggleMulti(key: string, value: string): void {
    const current = draft.multi[key] ?? [];
    if (current.includes(value)) {
      draft.multi[key] = current.filter((item) => item !== value);
      return;
    }
    draft.multi[key] = [...current, value];
  }

  function toggleBool(key: string): void {
    draft.bool[key] = !draft.bool[key];
  }

  function textPlaceholder(field: ElicitationField): string {
    if (field.description) {
      return field.description;
    }
    return "Enter your answer...";
  }

  function otherPlaceholder(field: ElicitationField): string {
    if (field.otherTitle) {
      return `${field.otherTitle} (optional)`;
    }
    return "Other (optional)";
  }

  function handleSubmit(event: SubmitEvent): void {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    const content = buildElicitationContent(fields, draft);
    onResolve(prompt.requestId, "accept", content);
  }

  function handleDecline(): void {
    onResolve(prompt.requestId, "decline");
  }

  function handleCancel(): void {
    onResolve(prompt.requestId, "cancel");
  }
</script>

<section class="elicit-card" aria-label="Agent question">
  <div class="elicit-head">
    <div class="elicit-title-row">
      <svg
        class="elicit-icon"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.5" />
        <path
          d="M6.2 6.3a1.8 1.8 0 0 1 3.5.6c0 1.1-1.7 1.3-1.7 2.4"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
        <circle cx="8" cy="11.6" r="0.8" fill="currentColor" />
      </svg>
      <span class="elicit-title">{headingText()}</span>
    </div>
    <button
      type="button"
      class="icon-btn"
      title="Cancel (Esc)"
      aria-label="Cancel question"
      onclick={handleCancel}
    >
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
        <path
          d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </svg>
    </button>
  </div>

  <form class="elicit-form" onsubmit={handleSubmit}>
    {#if fields.length > 0}
      <div class="elicit-body">
        {#each fields as field, index (field.key)}
          <div class="elicit-field">
            <div class="elicit-field-head">
              <span class="elicit-question">
                {#if fields.length > 1}
                  <span class="elicit-index">{index + 1}.</span>
                {/if}
                {field.title}
                {#if field.required}
                  <span class="elicit-required" aria-hidden="true">*</span>
                {/if}
              </span>
              {#if field.kind === "multi-select"}
                <span class="elicit-hint">Select one or more</span>
              {/if}
            </div>

            {#if field.description && field.kind !== "text"}
              <p class="elicit-desc">{field.description}</p>
            {/if}

            {#if field.kind === "single-select"}
              <div
                class="elicit-options"
                role="radiogroup"
                aria-label={field.title}
              >
                {#each field.options as option (option.const)}
                  {@const selected = isSingleSelected(field.key, option.const)}
                  <button
                    type="button"
                    role="radio"
                    class="elicit-option"
                    class:selected
                    aria-checked={selected}
                    onclick={() => toggleSingle(field.key, option.const)}
                  >
                    <span class="elicit-radio" aria-hidden="true">
                      {#if selected}
                        <span class="elicit-radio-dot"></span>
                      {/if}
                    </span>
                    <span class="elicit-option-label">{option.title}</span>
                  </button>
                {/each}
              </div>
            {:else if field.kind === "multi-select"}
              <div
                class="elicit-options"
                role="group"
                aria-label={field.title}
              >
                {#each field.options as option (option.const)}
                  {@const selected = isMultiSelected(field.key, option.const)}
                  <button
                    type="button"
                    role="checkbox"
                    class="elicit-option"
                    class:selected
                    aria-checked={selected}
                    onclick={() => toggleMulti(field.key, option.const)}
                  >
                    <span class="elicit-check" aria-hidden="true">
                      {#if selected}
                        <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                          <path
                            d="M2.5 6.2 4.8 8.5 9.5 3.5"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                          />
                        </svg>
                      {/if}
                    </span>
                    <span class="elicit-option-label">{option.title}</span>
                  </button>
                {/each}
              </div>
            {:else if field.kind === "boolean"}
              {@const checked = Boolean(draft.bool[field.key])}
              <button
                type="button"
                role="checkbox"
                class="elicit-option"
                class:selected={checked}
                aria-checked={checked}
                onclick={() => toggleBool(field.key)}
              >
                <span class="elicit-check" aria-hidden="true">
                  {#if checked}
                    <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
                      <path
                        d="M2.5 6.2 4.8 8.5 9.5 3.5"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  {/if}
                </span>
                <span class="elicit-option-label">{field.title}</span>
              </button>
            {:else if field.kind === "number"}
              <input
                type="number"
                class="elicit-input"
                aria-label={field.title}
                placeholder="Enter a number..."
                bind:value={draft.num[field.key]}
              />
            {:else}
              <input
                type="text"
                class="elicit-input"
                aria-label={field.title}
                placeholder={textPlaceholder(field)}
                bind:value={draft.text[field.key]}
              />
            {/if}

            {#if field.otherKey}
              <input
                type="text"
                class="elicit-input elicit-other"
                aria-label={`${field.title} — ${field.otherTitle ?? "Other"}`}
                placeholder={otherPlaceholder(field)}
                bind:value={draft.text[field.otherKey]}
              />
            {/if}
          </div>
        {/each}
      </div>
    {/if}

    <div class="elicit-actions">
      <button
        type="submit"
        class="btn btn-primary"
        disabled={!canSubmit}
      >
        Submit
      </button>
      <button
        type="button"
        class="btn"
        onclick={handleDecline}
      >
        Decline
      </button>
    </div>
  </form>
</section>

<style>
  .elicit-card {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 8px;
    background: var(--agy-surface-1);
    border: 1px solid var(--agy-border);
  }

  .elicit-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .elicit-title-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    color: var(--agy-fg);
    font-size: 12.5px;
    font-weight: 500;
  }

  .elicit-icon {
    flex-shrink: 0;
    color: var(--agy-fg-muted);
  }

  .elicit-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .elicit-form {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .elicit-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-height: 300px;
    overflow-y: auto;
    padding-right: 2px;
  }

  .elicit-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .elicit-field-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }

  .elicit-question {
    font-size: 12.5px;
    font-weight: 500;
    color: var(--agy-fg);
    line-height: 1.4;
  }

  .elicit-index {
    color: var(--agy-fg-subtle);
    margin-right: 4px;
  }

  .elicit-required {
    color: var(--agy-danger);
    margin-left: 2px;
  }

  .elicit-hint {
    font-size: 11px;
    color: var(--agy-fg-subtle);
  }

  .elicit-desc {
    font-size: 11.5px;
    color: var(--agy-fg-muted);
    line-height: 1.4;
  }

  .elicit-options {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .elicit-option {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    width: 100%;
    padding: 6px 8px;
    border-radius: var(--agy-r-md);
    border: 1px solid var(--agy-border);
    background: var(--agy-surface-2);
    color: var(--agy-fg);
    font-size: 12px;
    line-height: 1.4;
    text-align: left;
    transition: background 120ms ease, border-color 120ms ease;
  }

  .elicit-option:hover {
    background: var(--agy-surface-hover);
    border-color: var(--agy-border-strong);
  }

  .elicit-option.selected {
    border-color: var(--agy-accent);
    background: color-mix(in srgb, var(--agy-accent) 14%, var(--agy-surface-2));
  }

  .elicit-radio {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    margin-top: 1px;
    border-radius: 999px;
    border: 1px solid var(--agy-border-strong);
    background: var(--agy-bg);
    flex-shrink: 0;
  }

  .elicit-option.selected .elicit-radio {
    border-color: var(--agy-accent);
  }

  .elicit-radio-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--agy-accent);
  }

  .elicit-check {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    margin-top: 1px;
    border-radius: 3px;
    border: 1px solid var(--agy-border-strong);
    background: var(--agy-bg);
    color: var(--agy-accent-fg);
    flex-shrink: 0;
  }

  .elicit-option.selected .elicit-check {
    border-color: var(--agy-accent);
    background: var(--agy-accent);
  }

  .elicit-option-label {
    word-break: break-word;
  }

  .elicit-input {
    width: 100%;
    height: 28px;
    padding: 0 8px;
    border-radius: var(--agy-r-md);
    border: 1px solid var(--agy-border);
    background: var(--agy-bg);
    color: var(--agy-fg);
    font-size: 12px;
  }

  .elicit-input::placeholder {
    color: var(--agy-fg-subtle);
  }

  .elicit-input:focus {
    outline: none;
    border-color: var(--agy-border-focus);
  }

  .elicit-other {
    margin-top: 2px;
  }

  .elicit-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }
</style>
