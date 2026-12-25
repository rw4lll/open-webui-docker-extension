import { Box, Button, Stack, TextField, Typography } from '@mui/material';
import { useCallback, useRef, useState } from 'react';

import { runDiagnostics } from '../services/diagnostics';
import { getDDClient } from '../services/dockerDesktopClient';
import type { ExtensionConfig } from '../types';
import { toErrorMessage } from '../utils/dockerCliError';

interface DiagnosticsPanelProps {
  config: Pick<ExtensionConfig, 'image' | 'port' | 'provisioner'>;
  shownStatus?: unknown;
}

export function DiagnosticsPanel({ config, shownStatus }: DiagnosticsPanelProps) {
  const [report, setReport] = useState('');
  const [running, setRunning] = useState(false);
  const [copyLabel, setCopyLabel] = useState('Copy report');
  const reportRef = useRef<HTMLTextAreaElement | null>(null);

  const handleRun = useCallback(async () => {
    setRunning(true);
    setCopyLabel('Copy report');
    try {
      setReport(await runDiagnostics({ config, client: getDDClient(), shownStatus }));
    } catch (error) {
      setReport(`Diagnostics could not run: ${toErrorMessage(error)}`);
    } finally {
      setRunning(false);
    }
  }, [config, shownStatus]);

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(report);
      setCopyLabel('Copied');
    } catch {
      reportRef.current?.select();
      setCopyLabel('Selected, press Cmd/Ctrl+C');
    }
  }, [report]);

  return (
    <Box sx={{ mt: 3 }}>
      <Typography variant="subtitle2">Diagnostics</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        Tests each connection separately and collects recent extension logs. Sign-in tokens are
        removed.
      </Typography>
      <Stack direction="row" spacing={1.5}>
        <Button variant="outlined" onClick={() => void handleRun()} disabled={running}>
          {running ? 'Running diagnostics...' : 'Run diagnostics'}
        </Button>
        {report && (
          <Button variant="text" onClick={() => void handleCopy()} disabled={running}>
            {copyLabel}
          </Button>
        )}
      </Stack>
      {report && (
        <TextField
          multiline
          fullWidth
          minRows={8}
          maxRows={24}
          value={report}
          inputRef={reportRef}
          sx={{ mt: 2 }}
          slotProps={{
            htmlInput: {
              readOnly: true,
              'aria-label': 'Diagnostics report',
              style: { fontFamily: 'monospace', fontSize: 12 },
            },
          }}
        />
      )}
    </Box>
  );
}

export default DiagnosticsPanel;
