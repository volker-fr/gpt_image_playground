import type { AppSettings, TaskParams } from '../types'
import { resolveImageSpec, type ImageParameterContext } from '../domain/image'
import { getCustomProviderDefinition, resolveApiProfileModel, splitModelList, validateApiProfile } from '../providers/profileConfig'
import { isBuiltInProvider } from '../providers/providerOptions'
import { t, translateMessage } from './i18n'

export interface ModelComparisonTarget {
  profileId: string
  model: string
}

export function modelComparisonKey(target: ModelComparisonTarget) {
  return JSON.stringify([target.profileId, target.model])
}

export function resolveModelComparisonTarget(
  settings: AppSettings, target: ModelComparisonTarget, params: TaskParams, context: ImageParameterContext,
) {
  const profile = settings.profiles.find((item) => item.id === target.profileId)
  if (!profile || !splitModelList(profile.model).includes(target.model)) {
    return { error: t('modelPicker.modelUnavailable') }
  }

  const provider = getCustomProviderDefinition(settings, profile.provider)
  if (!provider && !isBuiltInProvider(profile.provider)) {
    return { error: t('runtimeErrors.providerNotFound', { providerId: profile.provider }) }
  }
  const resolved = resolveApiProfileModel(profile, target.model, provider)
  const error = validateApiProfile(resolved, provider)
  if (error) return { error: translateMessage(error) }

  const prepared = resolveImageSpec(settings, resolved, params, { ...context, formatPolicy: 'draft' })
  if (prepared.error) return { error: translateMessage(prepared.error) }
  return { profile: resolved, prepared, error: null }
}
