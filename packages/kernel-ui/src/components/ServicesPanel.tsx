import {
  Box,
  Button,
  ButtonSize,
  ButtonVariant,
  FontWeight,
  Text as TextComponent,
  TextColor,
  TextVariant,
} from '@metamask/design-system-react';
import type {
  LanguageModelConfig,
  LanguageModelState,
} from '@consensys/kernel-browser-runtime';
import { useCallback, useEffect, useState } from 'react';

import { usePanelContext } from '../context/PanelContext.tsx';
import { describeError } from '../services/describe-error.ts';

const inputStyle =
  'flex items-center h-9 px-3 rounded border border-border-default text-sm bg-background-default text-text-default transition-colors hover:bg-background-hover focus:outline-none focus:ring-2 focus:ring-primary-default';

const DEFAULT_BASE_URL = 'http://localhost:11434';

type Kind = LanguageModelConfig['kind'];

/**
 * @param state - The service's configuration, and why it is not in effect.
 * @param state.config - The configuration.
 * @param state.error - Why the configuration is not in effect, if it is not.
 * @returns A line saying what the service asks.
 */
const describeState = ({ config, error }: LanguageModelState): string => {
  if (config === null) {
    return 'Not configured: a vat asking the language model service gets an error.';
  }
  const model = config.model ? `, model ${config.model}` : '';
  const where =
    config.kind === 'open-v1'
      ? `the Open /v1 server at ${config.baseUrl}${model}${config.hasApiKey ? ', with an API key' : ''}`
      : `a model in another kernel${model}`;
  return error === null
    ? `In effect: ${where}.`
    : `Configured as ${where}, but not in effect: ${error}`;
};

/**
 * Configure the kernel's language model service: an Open /v1 server, such as
 * a local Ollama or a hosted API, or a model in another kernel, reached by
 * its ocap URL. A change is in effect from the service's next request, and
 * kept across restarts.
 *
 * @returns The panel.
 */
export const ServicesPanel: React.FC = () => {
  // Quietly: a configuration may carry an API key, which the message panel
  // would show.
  const { callKernelMethodQuietly: callKernelMethod } = usePanelContext();
  const [state, setState] = useState<LanguageModelState | undefined>();
  const [kind, setKind] = useState<Kind>('open-v1');
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [apiKey, setApiKey] = useState('');
  const [url, setUrl] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<string[] | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [isBusy, setIsBusy] = useState(false);

  const show = useCallback((next: LanguageModelState) => {
    setState(next);
    const { config } = next;
    if (config === null) {
      return;
    }
    setKind(config.kind);
    setModel(config.model ?? '');
    if (config.kind === 'open-v1') {
      setBaseUrl(config.baseUrl);
    } else {
      setUrl(config.url);
    }
  }, []);

  useEffect(() => {
    callKernelMethod({ method: 'getLanguageModelConfig', params: [] })
      .then(show)
      .catch((error: unknown) => setProblem(describeError(error)));
  }, [callKernelMethod, show]);

  const draft = (): LanguageModelConfig =>
    kind === 'open-v1'
      ? {
          kind,
          baseUrl: baseUrl.trim(),
          ...(model.trim() && { model: model.trim() }),
          ...(apiKey && { apiKey }),
        }
      : {
          kind,
          url: url.trim(),
          ...(model.trim() && { model: model.trim() }),
        };

  const run = async (work: () => Promise<void>): Promise<void> => {
    setIsBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem(describeError(error));
    } finally {
      setIsBusy(false);
    }
  };

  const findModels = async (): Promise<void> =>
    run(async () => {
      setModels(
        await callKernelMethod({
          method: 'listLanguageModels',
          params: { config: draft() },
        }),
      );
    });

  const save = async (config: LanguageModelConfig | null): Promise<void> =>
    run(async () => {
      show(
        await callKernelMethod({
          method: 'setLanguageModelConfig',
          params: { config },
        }),
      );
      setApiKey('');
    });

  const isComplete =
    kind === 'open-v1' ? baseUrl.trim() !== '' : url.trim() !== '';
  const hasKey = state?.config?.kind === 'open-v1' && state.config.hasApiKey;

  return (
    <Box className="bg-section p-4 rounded mb-4 flex flex-col gap-4">
      <Box>
        <TextComponent
          variant={TextVariant.BodySm}
          fontWeight={FontWeight.Medium}
        >
          Language model service
        </TextComponent>
        <p className="m-0 mt-1 text-xs text-text-muted">
          What a vat naming <code>languageModelService</code> asks. A request
          for the model <code>default</code> asks for the model set here.
        </p>
      </Box>

      {state && (
        <TextComponent
          variant={TextVariant.BodySm}
          color={
            state.error === null
              ? TextColor.TextAlternative
              : TextColor.ErrorDefault
          }
          data-testid="lms-state"
        >
          {describeState(state)}
        </TextComponent>
      )}

      <Box className="flex gap-4 text-sm text-text-default" role="radiogroup">
        {(
          [
            ['open-v1', 'Open /v1 server'],
            ['remote', 'Model in another kernel'],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className="flex items-center gap-2">
            <input
              type="radio"
              name="lms-kind"
              value={value}
              checked={kind === value}
              onChange={() => {
                setKind(value);
                setModels(undefined);
              }}
              data-testid={`lms-kind-${value}`}
            />
            {label}
          </label>
        ))}
      </Box>

      {kind === 'open-v1' ? (
        <Box className="flex flex-col gap-2">
          <label htmlFor="lms-base-url" className="text-sm text-text-default">
            Base URL:
          </label>
          <input
            id="lms-base-url"
            className={inputStyle}
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder={DEFAULT_BASE_URL}
            data-testid="lms-base-url"
          />
          <label htmlFor="lms-api-key" className="text-sm text-text-default">
            API key:
          </label>
          <input
            id="lms-api-key"
            type="password"
            autoComplete="off"
            className={inputStyle}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={hasKey ? 'Saved: leave empty to keep it' : 'None'}
            data-testid="lms-api-key"
          />
        </Box>
      ) : (
        <Box className="flex flex-col gap-2">
          <label htmlFor="lms-url" className="text-sm text-text-default">
            Ocap URL of the model:
          </label>
          <input
            id="lms-url"
            className={inputStyle}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="ocap:…"
            data-testid="lms-url"
          />
        </Box>
      )}

      <Box className="flex flex-col gap-2">
        <label htmlFor="lms-model" className="text-sm text-text-default">
          Model{kind === 'remote' ? " (the other kernel's own if empty)" : ''}:
        </label>
        <input
          id="lms-model"
          className={inputStyle}
          value={model}
          onChange={(event) => setModel(event.target.value)}
          list="lms-models"
          placeholder="e.g. llama3.2"
          data-testid="lms-model"
        />
        <datalist id="lms-models">
          {models?.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        {models && (
          <Box className="flex flex-wrap gap-2" data-testid="lms-models">
            {models.length === 0 && (
              <TextComponent variant={TextVariant.BodyXs}>
                The server lists no models.
              </TextComponent>
            )}
            {models.map((name) => (
              <button
                key={name}
                type="button"
                className={`px-2 py-1 rounded text-xs border ${name === model ? 'border-primary-default text-primary-default' : 'border-border-default text-text-default hover:bg-background-hover'}`}
                onClick={() => setModel(name)}
              >
                {name}
              </button>
            ))}
          </Box>
        )}
      </Box>

      <Box className="flex flex-wrap items-center gap-3">
        <Button
          size={ButtonSize.Sm}
          variant={ButtonVariant.Secondary}
          isDisabled={isBusy || !isComplete}
          onClick={() => {
            findModels().catch(() => undefined);
          }}
          data-testid="lms-find-models"
        >
          Find models
        </Button>
        <Button
          size={ButtonSize.Sm}
          variant={ButtonVariant.Primary}
          isDisabled={isBusy || !isComplete}
          onClick={() => {
            save(draft()).catch(() => undefined);
          }}
          data-testid="lms-save"
        >
          Save
        </Button>
        <Button
          size={ButtonSize.Sm}
          variant={ButtonVariant.Secondary}
          isDisabled={isBusy || !state?.config}
          onClick={() => {
            save(null).catch(() => undefined);
          }}
          data-testid="lms-clear"
        >
          Clear
        </Button>
        {problem && (
          <TextComponent
            variant={TextVariant.BodySm}
            color={TextColor.ErrorDefault}
            data-testid="lms-problem"
          >
            {problem}
          </TextComponent>
        )}
      </Box>
    </Box>
  );
};
