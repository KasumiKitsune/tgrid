import { installHanziResolver } from 'klatt-lf-synth/hanzi';
import type { PluginContext } from '../../types';
import { createPluginController, type PhoneticsPluginController } from './uiPanel.js';

export const PHONETICS_SYNTH_LAB_ID = 'phonetics.synth-lab';

installHanziResolver();
const sharedController = createPluginController();
let initialized = false;

export function getPhoneticsSynthLabController(): PhoneticsPluginController {
  return sharedController;
}

export function ensurePhoneticsControllerInit(ctx: PluginContext): PhoneticsPluginController {
  installHanziResolver();
  if (!initialized) {
    initialized = true;
    sharedController.initFromSettings(ctx);
  }
  return sharedController;
}

export function resetPhoneticsControllerState(): void {
  initialized = false;
  sharedController.disposeAll();
}
