<script setup lang="ts">
import { computed } from 'vue'
import type { Asset } from '../../../services/assetApi'
import { CPU_BENCHMARK_META, suggestCpuName } from '../../../services/cpuBenchmarks'
import {
  CPU_TIER_ACCENT,
  CPU_TIER_STEP,
  CPU_TIER_TOTAL,
  cpuPerformanceOf,
} from '../../../services/cpuDisplay'

const props = defineProps<{ asset?: Asset; cpu?: string }>()

const rawCpu = computed(() => String(props.cpu ?? props.asset?.cpu ?? '').trim())
const hasCpuInput = computed(() => Boolean(rawCpu.value) && rawCpu.value !== '—')
const performance = computed(() => cpuPerformanceOf(rawCpu.value))
const accent = computed(() =>
  performance.value ? CPU_TIER_ACCENT[performance.value.tier.key] : CPU_TIER_ACCENT.entry,
)
const litSteps = computed(() => (performance.value ? CPU_TIER_STEP[performance.value.tier.key] : 0))

/** 悬浮说明：讲清分数从哪来，以及匹配失败的下一步动作 */
const tooltipLines = computed<string[]>(() => {
  const perf = performance.value
  if (perf) {
    const lines = [
      `匹配基准型号：${perf.benchmarkName}`,
      `PassMark CPU Mark：${perf.score.toLocaleString()} 分`,
      `档位：${perf.tier.label}（第 ${CPU_TIER_STEP[perf.tier.key]} / ${CPU_TIER_TOTAL} 档）`,
      `基准库排名：第 ${perf.rank.toLocaleString()} / ${perf.total.toLocaleString()} 位`,
    ]
    if (perf.sockets > 1) {
      lines.push(`单据标注 ${perf.sockets} 路，按 ${perf.unitScore.toLocaleString()} × ${perf.sockets} 折算`)
    }
    lines.push(`数据来源：PassMark 本地缓存（${CPU_BENCHMARK_META.fetchedAt} 快照）`)
    return lines
  }
  if (!hasCpuInput.value) return ['未填写 CPU 型号', '填写具体型号（如 i5-1240P）后可自动评级']
  const suggestion = suggestCpuName(rawCpu.value)
  if (suggestion) return ['该型号未收录在基准库', `疑似 ${suggestion}，请核对型号后重新保存`]
  return ['该型号未收录在基准库', '型号可能不完整，请补全系列数字（如 i5-1240P）']
})
</script>

<template>
  <a-tooltip placement="topLeft">
    <template #title>
      <div class="cpu-tip">
        <div v-for="line in tooltipLines" :key="line" class="cpu-tip__line">{{ line }}</div>
      </div>
    </template>

    <div v-if="performance" class="cpu-perf" :style="{ '--cpu-accent': accent }">
      <div class="cpu-perf__head">
        <span class="cpu-perf__score">{{ performance.score.toLocaleString() }}</span>
        <span class="cpu-perf__tier">{{ performance.tier.label }}</span>
      </div>
      <div class="cpu-perf__scale" aria-hidden="true">
        <i
          v-for="step in CPU_TIER_TOTAL"
          :key="step"
          :class="{ 'is-on': step <= litSteps }"
        />
      </div>
    </div>

    <span v-else-if="hasCpuInput" class="cpu-perf__missing">未收录</span>
    <span v-else class="cpu-perf__blank">—</span>
  </a-tooltip>
</template>

<style scoped>
.cpu-perf {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.cpu-perf__head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  line-height: 1.15;
}

.cpu-perf__score {
  color: #1f2333;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}

.cpu-perf__tier {
  color: var(--cpu-accent);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.cpu-perf__scale {
  display: flex;
  gap: 2px;
  width: 100%;
}

.cpu-perf__scale i {
  flex: 1 1 0;
  height: 4px;
  background: #e9ecf2;
  border-radius: 1px;
  transition: background-color 0.2s ease;
}

.cpu-perf__scale i.is-on {
  background: var(--cpu-accent);
}

.cpu-perf__missing {
  color: #9aa1b1;
  font-size: 12px;
  border-bottom: 1px dashed #d6dae4;
  cursor: help;
}

.cpu-perf__blank {
  color: #c6cad6;
}

.cpu-tip {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-width: 280px;
  font-size: 12px;
  line-height: 1.5;
}

.cpu-tip__line {
  white-space: normal;
}
</style>
