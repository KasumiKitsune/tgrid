import React from 'react';
import { DeclarativePluginRibbon } from '../../../components/DeclarativePluginRibbon';
import type {
  PluginContext,
  PluginRibbonGroupSpec,
  PluginRibbonProps
} from '../../types';
import { ensurePhoneticsControllerInit } from './controller';
import { ensurePhoneticsRuntimeActivated } from './runtime';
import { buildRibbonGroups } from './uiPanel.js';

function subscribePhoneticsRibbon(ctx: PluginContext, bump: () => void): () => void {
  ensurePhoneticsRuntimeActivated(ctx);
  const controller = ensurePhoneticsControllerInit(ctx);
  controller.listeners.add(bump);
  return () => {
    controller.listeners.delete(bump);
  };
}

function getPhoneticsRibbonGroups(ctx: PluginContext): PluginRibbonGroupSpec[] {
  const controller = ensurePhoneticsControllerInit(ctx);
  return buildRibbonGroups(ctx, controller);
}

export const PhoneticsSynthLabRibbon: React.FC<PluginRibbonProps> = ({
  ctx,
  pluginId,
  onOpenSidebar
}) => {
  void pluginId;
  void onOpenSidebar;

  return (
    <DeclarativePluginRibbon
      ctx={ctx}
      getGroups={getPhoneticsRibbonGroups}
      svgIdPrefix="psl_rb"
      onSubscribe={subscribePhoneticsRibbon}
      subscribeToJobs={false}
      subscribeToModels={false}
    />
  );
};
