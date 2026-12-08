import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogActions, FormError, primaryButton, secondaryButton } from '../ui';
import { type MediaFailure, usePrefs } from './audio';
import { answerCameraPrompt, useVoice } from './connection';
import { CameraPreview } from './VoiceSettings';

// Nothing is published until the user has seen the preview and confirmed it.
export function CameraPrompt() {
  const voice = useVoice();
  return voice.cameraPrompt && voice.status === 'connected' ? <PromptDialog /> : null;
}

function PromptDialog() {
  const { t } = useTranslation('voice');
  const prefs = usePrefs();
  const [error, setError] = useState<MediaFailure | null>(null);
  const cancel = () => answerCameraPrompt(false);
  return (
    <Dialog title={t('cameraPrompt.title')} onClose={cancel}>
      <CameraPreview deviceId={prefs.videoDeviceId} onError={setError} />
      {error && <FormError message={t(`errors.camera.${error}`)} />}
      <DialogActions>
        <button type="button" className={secondaryButton} onClick={cancel}>
          {t('cameraPrompt.cancel')}
        </button>
        <button type="button" className={primaryButton} disabled={error !== null} onClick={() => answerCameraPrompt(true)}>
          {t('cameraPrompt.confirm')}
        </button>
      </DialogActions>
    </Dialog>
  );
}
