<script setup lang="ts">
import { computed } from 'vue'
import { useWorkspace } from '../useWorkspace'
import { LOAN_TERM_DAYS, dateAfterDays } from '../helpers'

const ws = useWorkspace()

const loanBaseDate = computed(() => ws.loanDraft.loanDate || ws.today)
const selectedTerm = computed(() => {
  if (!ws.loanDraft.dueDate) return undefined
  return LOAN_TERM_DAYS.find((term) => ws.loanDraft.dueDate === dateAfterDays(loanBaseDate.value, term))
})

function applyTerm(days: number) {
  // 未填领用日期时先补今天，确保借期基准一致
  if (!ws.loanDraft.loanDate) ws.loanDraft.loanDate = ws.today
  ws.loanDraft.dueDate = dateAfterDays(ws.today, days)
}
</script>

<template>
  <a-modal
    v-model:open="ws.loanModalOpen"
    title="登记资产领用"
    :confirm-loading="ws.saving"
    @ok="ws.saveCheckout"
  >
    <a-descriptions
      v-if="ws.selectedLoanAsset"
      size="small"
      :column="1"
      class="checkout-asset-details"
    >
      <a-descriptions-item label="资产">{{ ws.selectedLoanAsset.name }}</a-descriptions-item>
      <a-descriptions-item label="编号">{{ ws.selectedLoanAsset.id }}</a-descriptions-item>
    </a-descriptions>
    <a-form layout="vertical">
      <a-form-item label="借用人" required
        ><a-input v-model:value="ws.loanDraft.borrower" placeholder="请输入借用人姓名"
      /></a-form-item>
      <a-form-item label="领用日期" required
        ><a-input v-model:value="ws.loanDraft.loanDate" type="date"
      /></a-form-item>
      <a-form-item label="借用时长">
        <a-radio-group :value="selectedTerm" @change="(e: any) => applyTerm(Number(e.target.value))">
          <a-radio-button v-for="term in LOAN_TERM_DAYS" :key="term" :value="term"
            >{{ term }} 天</a-radio-button
          >
        </a-radio-group>
      </a-form-item>
      <a-form-item label="预计归还日期"
        ><a-input v-model:value="ws.loanDraft.dueDate" type="date"
      /></a-form-item>
    </a-form>
  </a-modal>
</template>
