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
import type { ClusterConfig, KRef, SubclusterId } from '@consensys/ocap-kernel';
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePanelContext } from '../context/PanelContext.tsx';
import {
  readText,
  releaseResult,
  streamPlan,
} from '../services/stream-demo.ts';
import { describeError } from '../services/describe-error.ts';

const inputStyle =
  'flex items-center h-9 px-3 rounded border border-border-default text-sm bg-background-default text-text-default transition-colors hover:bg-background-hover focus:outline-none focus:ring-2 focus:ring-primary-default';

const paneStyle =
  'w-full h-80 p-3 rounded border border-border-default bg-background-default text-text-default font-mono text-sm whitespace-pre-wrap resize-none';

/**
 * A text area that follows its text to the end as it grows.
 *
 * @param props - Props.
 * @param props.id - The text area's id.
 * @param props.label - Its label.
 * @param props.text - Its text.
 * @returns The labelled text area.
 */
const Pane: React.FC<{ id: string; label: string; text: string }> = ({
  id,
  label,
  text,
}) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.scrollTop = ref.current.scrollHeight;
    }
  }, [text]);
  return (
    <Box className="flex flex-col min-w-0">
      <label htmlFor={id} className="mb-1 text-sm text-text-default">
        {label}
      </label>
      <textarea
        id={id}
        ref={ref}
        value={text}
        readOnly
        className={paneStyle}
        data-testid={id}
      />
    </Box>
  );
};

/**
 * Streams a plan from a subcluster whose root's `streamPlan()` hands out two
 * readers of text, `{ raw, redacted }`, and shows each in its own box, read
 * independently. Each run launches the subcluster and terminates it after.
 *
 * @param props - Props.
 * @param props.makeClusterConfig - Makes the subcluster for a model.
 * @param props.defaultModel - The model to start with.
 * @param props.description - What the vat does, shown above the panes.
 * @returns The stream demo panel.
 */
export const StreamDemo: React.FC<{
  makeClusterConfig: (model: string) => ClusterConfig;
  defaultModel?: string;
  description?: string;
}> = ({ makeClusterConfig, defaultModel = '', description }) => {
  const { callKernelMethodQuietly: callKernelMethod, logMessage } =
    usePanelContext();
  const [model, setModel] = useState(defaultModel);
  const [raw, setRaw] = useState('');
  const [redacted, setRedacted] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const stopRequested = useRef(false);

  const run = useCallback(async () => {
    setRaw('');
    setRedacted('');
    setIsRunning(true);
    stopRequested.current = false;
    let subclusterId: SubclusterId | undefined;
    try {
      const launched = await callKernelMethod({
        method: 'launchSubcluster',
        params: { config: makeClusterConfig(model) },
      });
      subclusterId = launched.subclusterId;
      const bootstrapKpid = launched.bootstrapResult?.kpid;
      if (bootstrapKpid) {
        await callKernelMethod({
          method: 'releaseResult',
          params: [bootstrapKpid],
        });
      }
      const readers = await streamPlan({
        callKernelMethod,
        rootKref: launched.rootKref,
      });
      const pump = async (
        reader: KRef,
        append: (update: (text: string) => string) => void,
      ): Promise<void> => {
        for await (const piece of readText({ callKernelMethod, reader })) {
          append((text) => text + piece);
          if (stopRequested.current) {
            break;
          }
        }
      };
      try {
        // Each box reads its own vat's reader, at that vat's pace.
        await Promise.all([
          pump(readers.raw, setRaw),
          pump(readers.redacted, setRedacted),
        ]);
      } finally {
        await releaseResult({ callKernelMethod, kpid: readers.kpid });
      }
    } catch (error) {
      logMessage(`Stream demo failed: ${describeError(error)}`, 'error');
    } finally {
      if (subclusterId) {
        await callKernelMethod({
          method: 'terminateSubcluster',
          params: { id: subclusterId },
        }).catch((error: unknown) =>
          logMessage(
            `Failed to terminate subcluster "${subclusterId}": ${describeError(error)}`,
            'error',
          ),
        );
      }
      setIsRunning(false);
    }
  }, [callKernelMethod, logMessage, makeClusterConfig, model]);

  return (
    <Box className="bg-section p-4 rounded mb-4">
      <TextComponent
        variant={TextVariant.BodySm}
        fontWeight={FontWeight.Medium}
        className="mb-2"
      >
        Stream Demo
      </TextComponent>
      {description && (
        <p className="text-text-muted text-sm mt-0 mb-4">{description}</p>
      )}
      <Box className="flex flex-col sm:flex-row gap-3 mb-4 sm:items-end">
        <Box className="flex flex-col flex-1">
          <label
            htmlFor="stream-demo-model"
            className="mb-1 text-sm text-text-default"
          >
            Model:
          </label>
          <input
            id="stream-demo-model"
            type="text"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder="e.g. llama3.2"
            disabled={isRunning}
            data-testid="stream-demo-model"
            className={inputStyle}
          />
        </Box>
        <Button
          variant={isRunning ? ButtonVariant.Secondary : ButtonVariant.Primary}
          size={ButtonSize.Sm}
          onClick={() => {
            if (isRunning) {
              stopRequested.current = true;
            } else {
              run().catch(() => undefined);
            }
          }}
          isDisabled={!isRunning && !model.trim()}
          className="h-9 rounded-md"
          data-testid="stream-demo-button"
        >
          <TextComponent
            variant={TextVariant.BodyMd}
            color={
              isRunning ? TextColor.PrimaryDefault : TextColor.PrimaryInverse
            }
            className="select-none"
          >
            {isRunning ? 'Stop' : 'Start'}
          </TextComponent>
        </Button>
      </Box>
      <Box className="grid grid-cols-2 gap-3">
        <Pane id="stream-demo-raw" label="Writer vat (unredacted)" text={raw} />
        <Pane
          id="stream-demo-redacted"
          label="Redactor vat (redacted)"
          text={redacted}
        />
      </Box>
    </Box>
  );
};
