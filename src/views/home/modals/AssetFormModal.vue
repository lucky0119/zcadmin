<script setup lang="ts">
import { computed } from 'vue'
import { statuses } from '../helpers'
import { useWorkspace } from '../useWorkspace'
import { suggestCpuName } from '../../../services/cpuBenchmarks'
import { cpuPerformanceOf } from '../../../services/cpuDisplay'
import {
  buildSuggestionIndex,
  filterSuggestions,
  type AssetSuggestion,
} from '../../../services/assetSuggestions'

const ws = useWorkspace()

/** 台账必填项：与服务端 validation.mjs 的 isAsset 校验保持一致 */
const requiredFieldKeys = ['id', 'name', 'category', 'purchaseDate']

/** 序列号查重：与库内其他资产重复时返回该资产（提示当前在库并阻止保存） */
const duplicateSerial = computed(() => {
  const sn = String(ws.assetDraft.serialNumber ?? '').trim()
  if (!sn) return null
  return ws.assets.find((a) => a.serialNumber?.trim() === sn && a.id !== ws.editingId) ?? null
})

/**
 * 台账历史值索引：按字段收集已录入过的值（次数降序），作为输入框的自动补全候选。
 * 依赖 ws.assets，资产增删改后自动重建；同一字段的候选量有上限，重建成本很低。
 */
const suggestionIndex = computed(() => buildSuggestionIndex(ws.assets))

function suggestionsFor(fieldKey: string): AssetSuggestion[] {
  return suggestionIndex.value.get(fieldKey) ?? []
}

function filterOption(input: string, option: unknown): boolean {
  return filterSuggestions(input, option as AssetSuggestion)
}

/**
 * CPU 输入的即时评级反馈。
 * 录对时直接给出档位与分数，让用户在保存前就确认型号有效；
 * 录错时不自动改写输入，只提示疑似型号，把判断权留给用户。
 */
const cpuFeedback = computed<{ tone: 'ok' | 'warn'; text: string } | null>(() => {
  const raw = String(ws.assetDraft.cpu ?? '').trim()
  if (!raw || raw === '—') return null
  const performance = cpuPerformanceOf(raw)
  if (performance) {
    return {
      tone: 'ok',
      text: `${performance.tier.label} · ${performance.score.toLocaleString()} 分`,
    }
  }
  const suggestion = suggestCpuName(raw)
  return {
    tone: 'warn',
    text: suggestion
      ? `基准库未收录，疑似 ${suggestion}，请核对后再保存`
      : '基准库未收录，型号可能不完整（如缺 i5-1240P 的数字部分）',
  }
})
</script>

<template>
  <a-modal
    v-model:open="ws.assetModalOpen"
    :title="ws.editingId ? '编辑资产' : '登记资产'"
    width="860px"
    :confirm-loading="ws.saving"
    @ok="ws.saveAsset"
  >
    <a-form layout="vertical" class="asset-form">
      <a-row :gutter="16">
        <a-col :xs="24" :sm="12">
          <a-form-item label="资产类型">
            <a-select
              v-model:value="ws.editingClass"
              :disabled="Boolean(ws.editingId)"
              @change="ws.updateDraftClass"
            >
              <a-select-option value="hardware">办公设备</a-select-option>
              <a-select-option value="network">网络设备</a-select-option>
              <a-select-option value="server">服务器设备</a-select-option>
            </a-select>
          </a-form-item>
        </a-col>
        <a-col v-for="field in ws.assetFields" :key="field.key" :xs="24" :sm="12">
          <a-form-item
            :label="field.label"
            :required="requiredFieldKeys.includes(field.key)"
            :validate-status="field.key === 'serialNumber' && duplicateSerial ? 'error' : ''"
            :help="
              field.key === 'serialNumber' && duplicateSerial
                ? `该序列号已存在：${duplicateSerial.name}（${duplicateSerial.id}）当前在库`
                : undefined
            "
          >
            <template v-if="field.key === 'cpu' && cpuFeedback" #extra>
              <span class="cpu-feedback" :class="`cpu-feedback--${cpuFeedback.tone}`">{{
                cpuFeedback.text
              }}</span>
            </template>
            <a-select v-if="field.kind === 'status'" v-model:value="ws.assetDraft.status">
              <a-select-option v-for="status in statuses" :key="status" :value="status">{{
                status
              }}</a-select-option>
            </a-select>
            <a-select v-else-if="field.kind === 'condition'" v-model:value="ws.assetDraft.condition">
              <a-select-option value="良好">良好</a-select-option>
              <a-select-option value="维修中">维修中</a-select-option>
              <a-select-option value="已报废">已报废</a-select-option>
            </a-select>
            <a-select
              v-else-if="field.kind === 'select'"
              :value="String(ws.fieldValue(field) ?? '')"
              @change="(value: unknown) => ws.setFieldValue(field, String(value))"
            >
              <a-select-option v-for="option in field.options" :key="option" :value="option">{{
                option
              }}</a-select-option>
            </a-select>
            <a-input-number
              v-else-if="field.kind === 'number'"
              v-model:value="ws.assetDraft.price"
              :min="0"
              :precision="2"
              class="full-width-input"
            />
            <a-input
              v-else-if="field.kind === 'date'"
              :value="String(ws.fieldValue(field) ?? '')"
              type="date"
              @update:value="(value: string) => ws.setFieldValue(field, value)"
            />
            <a-textarea
              v-else-if="field.kind === 'textarea'"
              :value="String(ws.fieldValue(field) ?? '')"
              :rows="2"
              placeholder="故障记录、配件更换记录等"
              @update:value="(value: string) => ws.setFieldValue(field, value)"
            />
            <a-input
              v-else-if="field.key === 'serialNumber'"
              :value="String(ws.fieldValue(field) ?? '')"
              placeholder="输入序列号，保存时自动查重"
              @update:value="(value: string) => ws.setFieldValue(field, value)"
            />
            <!-- 其余文本字段：用台账已有值做自动补全，统一录入口径 -->
            <a-auto-complete
              v-else-if="!field.disabled && suggestionsFor(field.key).length"
              :value="String(ws.fieldValue(field) ?? '')"
              :options="suggestionsFor(field.key)"
              :filter-option="filterOption"
              placeholder="输入或选择历史值"
              class="full-width-input suggest-input"
              @update:value="(value: string) => ws.setFieldValue(field, value)"
            >
              <template #option="item">
                <div class="suggest-option">
                  <span class="suggest-option__value">{{ item.value }}</span>
                  <span v-if="item.hint" class="suggest-option__hint">{{ item.hint }}</span>
                  <span v-else class="suggest-option__count">{{ item.count }} 次</span>
                </div>
              </template>
            </a-auto-complete>
            <a-input
              v-else
              :value="String(ws.fieldValue(field) ?? '')"
              :disabled="field.disabled"
              @update:value="(value: string) => ws.setFieldValue(field, value)"
            />
          </a-form-item>
        </a-col>
      </a-row>
    </a-form>
  </a-modal>
</template>

<style scoped>
.suggest-option {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.suggest-option__value {
  color: #242338;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.suggest-option__hint {
  flex: none;
  color: #4a5570;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.suggest-option__count {
  flex: none;
  color: #a2a8b8;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.cpu-feedback {
  display: inline-block;
  font-size: 12px;
  line-height: 1.5;
}

.cpu-feedback--ok {
  color: #0d9488;
}

.cpu-feedback--warn {
  color: #c2740a;
}
</style>
