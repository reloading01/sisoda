import { execFileSync } from 'node:child_process';

// LiveKit announces its RTC ports to browsers, so the test stack needs its own host ports.
const env = {
  ...process.env,
  LIVEKIT_RTC_TCP_PORT: '17881',
  LIVEKIT_RTC_UDP_PORT: '17882',
  LIVEKIT_TURN_UDP_PORT: '13478',
  LIVEKIT_TURN_TLS_PORT: '15349',
  LIVEKIT_TURN_RELAY_START: '31000',
  LIVEKIT_TURN_RELAY_END: '31099',
  MAILPIT_UI_PORT: '18025',
};
const compose = ['compose', '-p', 'sisoda-e2e', '-f', 'docker-compose.yml', '-f', 'e2e/compose.e2e.yml'];

export default function globalSetup() {
  if (process.env.E2E_REUSE_STACK) return;
  execFileSync('docker', [...compose, 'down', '-v', '--remove-orphans'], { stdio: 'inherit', env });
  execFileSync('docker', [...compose, 'up', '-d', '--build', '--wait'], { stdio: 'inherit', env });
}
