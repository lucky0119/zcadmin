/**
 * 资产表格的默认显示列（服务端下发给前端的初始偏好）。
 *
 * 字段键必须与前端 `src/views/home/helpers.ts` 的 `moduleFieldsForClass()` 完全一致：
 * 前端会用 moduleFields 过滤掉不认识的键，历史上这里写成 brand / model
 * 这类不存在的键，导致默认偏好被整列过滤、「CPU 性能」永远不显示。
 * 一致性由 `src/services/__tests__/columnKeys.spec.ts` 守住。
 */
export const DEFAULT_ASSET_COLUMN_PREFERENCES = {
  hardware: [
    'id',
    'name',
    'brandModel',
    'cpuScore',
    'serialNumber',
    'location',
    'owner',
    'department',
    'status',
  ],
  network: ['id', 'name', 'networkRole', 'brandModel', 'managementIp', 'location', 'owner', 'status'],
  server: ['id', 'name', 'hostname', 'brandModel', 'cpuScore', 'managementIp', 'rackLocation', 'status'],
}
