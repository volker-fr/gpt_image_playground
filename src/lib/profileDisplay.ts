import type { ApiProfile } from '../types'
import { DEFAULT_OPENAI_PROFILE_ENGLISH_NAME, isStockOpenAIProfile } from '../providers/profileConfig'
import { t } from './i18n'

export function getApiProfileDisplayName(profile: ApiProfile) {
  return isStockOpenAIProfile(profile) ? t(profile.name, DEFAULT_OPENAI_PROFILE_ENGLISH_NAME) : profile.name
}
