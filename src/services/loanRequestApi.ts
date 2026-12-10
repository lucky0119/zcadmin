import { apiRequest, jsonRequest } from './apiClient'

export type LoanRequestStatus = '待审批' | '已批准' | '已拒绝'

export interface LoanRequest {
  id: string
  assetId: string
  assetName: string
  /** 申请时的资产快照，供审批表格展示；历史记录可能缺失 */
  serialNumber?: string
  brandModel?: string
  cpu?: string
  borrower: string
  dueDate: string
  requestedBy: string
  requestedAt: string
  status: LoanRequestStatus
  reviewedAt: string
  reviewedBy?: string
  /** feishu = 员工在飞书里提交；页面提交的历史数据没有该字段 */
  source?: 'feishu' | 'page'
  feishuOpenId?: string
}

export const loanRequestApi = {
  async list(): Promise<LoanRequest[]> {
    return apiRequest<LoanRequest[]>('/api/loan-requests')
  },

  async create(assetId: string, borrower: string, dueDate: string): Promise<LoanRequest> {
    return apiRequest<LoanRequest>(
      '/api/loan-requests',
      jsonRequest('POST', { assetId, borrower, dueDate }),
    )
  },

  async review(id: string, action: 'approve' | 'reject'): Promise<LoanRequest> {
    return apiRequest<LoanRequest>(
      `/api/loan-requests/${encodeURIComponent(id)}/review`,
      jsonRequest('POST', { action }),
    )
  },
}
