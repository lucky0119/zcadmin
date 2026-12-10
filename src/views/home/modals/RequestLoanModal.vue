<script setup lang="ts">
import { computed } from 'vue'
import { useWorkspace } from '../useWorkspace'
import { LOAN_TERM_DAYS, dateAfterDays } from '../helpers'

const ws = useWorkspace()

const selectedTerm = computed(() => {
  if (!ws.requestDraft.dueDate) return undefined
  const days = LOAN_TERM_DAYS.find((term) => ws.requestDraft.dueDate === dateAfterDays(ws.today, term))
  return days
})

function applyTerm(days: number) {
  ws.requestDraft.dueDate = dateAfterDays(ws.today, days)
}
</script>

<template>
  <a-modal
    v-model:open="ws.requestModalOpen"
    title="申请领用资产"
    :confirm-loading="ws.saving"
    @ok="ws.submitLoanRequest"
  >
    <a-descriptions v-if="ws.requestAsset" size="small" :column="1" class="checkout-asset-details">
      <a-descriptions-item label="资产名称">{{ ws.requestAsset.name }}</a-descriptions-item>
      <a-descriptions-item label="资产编号">{{ ws.requestAsset.id }}</a-descriptions-item>
    </a-descriptions>
    <a-form layout="vertical">
      <a-form-item label="领用人" required
        ><a-input
          v-model:value="ws.requestDraft.borrower"
          :maxlength="30"
          placeholder="请输入领用人姓名"
      /></a-form-item>
      <a-form-item label="借用时长">
        <a-radio-group :value="selectedTerm" @change="(e: any) => applyTerm(Number(e.target.value))">
          <a-radio-button v-for="term in LOAN_TERM_DAYS" :key="term" :value="term"
            >{{ term }} 天</a-radio-button
          >
        </a-radio-group>
      </a-form-item>
      <a-form-item label="预计归还时间" required
        ><a-input v-model:value="ws.requestDraft.dueDate" type="date"
      /></a-form-item>
    </a-form>
    <a-typography-paragraph type="secondary"
      >提交后将由管理员审批，审批通过后资产方可领用。</a-typography-paragraph
    >
  </a-modal>
</template>
