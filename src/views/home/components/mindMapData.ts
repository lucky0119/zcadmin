export type MindTone = 'root' | 'purple' | 'blue' | 'teal' | 'amber' | 'gray'

export interface MindNodeData {
  label: string
  detail?: string
  tone?: MindTone
  children?: MindNodeData[]
}

/** 中文简写版 —— 与《资产编号规则说明.md》第一部分逐项对应 */
export const cnTree: MindNodeData[] = [
  {
    label: '资产编号规则',
    detail: '中文简写版',
    tone: 'root',
    children: [
      {
        label: '编码结构',
        detail: '大类 → 中类 → 数字子类 → 设备码 → MAC 后两位 → 采购年月',
        tone: 'purple',
        children: [
          { label: '大类字母', detail: 'Y 硬件 / R 软件', tone: 'gray' },
          { label: '中类字母', detail: 'B 办公 / W 网络 / F 服务器', tone: 'gray' },
          { label: '数字子类', detail: '0 电脑 / 1 其他电子 / 2 非电子', tone: 'gray' },
          { label: '设备码', detail: '01 / 02 / 03…', tone: 'gray' },
          {
            label: 'MAC 后两位',
            detail: '设备标识',
            tone: 'gray',
            children: [
              { label: '采购年月', detail: 'YYMM，如 2403', tone: 'gray' },
            ],
          },
        ],
      },
      {
        label: '硬件资产 Y',
        tone: 'blue',
        children: [
          {
            label: '办公设备 B',
            tone: 'gray',
            children: [
              {
                label: '0 电脑设备',
                tone: 'gray',
                children: [
                  {
                    label: '01 台式电脑',
                    detail: 'MAC 后两位',
                    tone: 'amber',
                    children: [
                      { label: '采购年月', detail: 'YYMM，如 2403', tone: 'gray' },
                    ],
                  },
                  {
                    label: '02 笔记本电脑',
                    detail: '序列号后两位',
                    tone: 'amber',
                    children: [
                      { label: '采购年月', detail: 'YYMM，如 2403', tone: 'gray' },
                    ],
                  },
                ],
              },
              {
                label: '1 其他电子设备',
                detail: '03–09',
                tone: 'gray',
                children: [
                  {
                    label: '显示器 / 打印机',
                    detail: '键盘鼠标 / U 盘 / 移动硬盘',
                    tone: 'amber',
                    children: [
                      { label: '采购年月', detail: 'YYMM，如 2403', tone: 'gray' },
                    ],
                  },
                  {
                    label: '标识段',
                    detail: '序列号后两位',
                    tone: 'amber',
                    children: [
                      { label: '采购年月', detail: 'YYMM，如 2403', tone: 'gray' },
                    ],
                  },
                ],
              },
            ],
          },
          {
            label: '网络设备 W',
            tone: 'gray',
            children: [
              {
                label: '0 网络设备',
                tone: 'gray',
                children: [
                  { label: '01 交换机', detail: 'MAC 后两位', tone: 'amber' },
                  { label: '02 路由器', detail: 'MAC 后两位', tone: 'amber' },
                ],
              },
            ],
          },
          {
            label: '服务器设备 F',
            tone: 'gray',
            children: [
              { label: '0 物理服务器', detail: '01 服务器 · SN 后两位', tone: 'amber' },
              { label: '1 存储设备', detail: '02 NAS 存储 · SN 后两位', tone: 'amber' },
              { label: '2 虚拟化', detail: '03 虚拟机 · 管理 IP 末两位', tone: 'amber' },
            ],
          },
        ],
      },
      {
        label: '软件资产 R',
        tone: 'teal',
        children: [
          {
            label: 'O 办公软件',
            detail: '办公套件 / 邮件系统 · 授权号后两位',
            tone: 'amber',
            children: [
              { label: '采购年月', detail: 'YYMM，如 2403', tone: 'gray' },
            ],
          },
          {
            label: 'D 设计软件',
            detail: '平面设计 / 三维建模 / 视频剪辑 · 授权号后两位',
            tone: 'amber',
            children: [
              { label: '采购年月', detail: 'YYMM，如 2403', tone: 'gray' },
            ],
          },
          {
            label: 'T 工具软件',
            detail: '开发工具 / 安全工具 / 运维工具 · 授权号后两位',
            tone: 'amber',
            children: [
              { label: '采购年月', detail: 'YYMM，如 2403', tone: 'gray' },
            ],
          },
        ],
      },
    ],
  },
]

/** 英语简写版 —— 与《资产编号规则说明.md》第二部分逐项对应 */
export const enTree: MindNodeData[] = [
  {
    label: '资产编号规则',
    detail: '英语简写版',
    tone: 'root',
    children: [
      {
        label: 'Structure',
        detail: 'Major → Middle → Subclass → Code → MAC last 2 → Purchase YYMM',
        tone: 'purple',
        children: [
          { label: 'Major', detail: 'H Hardware / SW Software', tone: 'gray' },
          { label: 'Middle', detail: 'O Office / N Network / S Server', tone: 'gray' },
          { label: 'Subclass', detail: '0 / 1 / 2', tone: 'gray' },
          { label: 'Device code', detail: '01 / 02 / 03…', tone: 'gray' },
          {
            label: 'MAC last 2',
            detail: 'ID segment',
            tone: 'gray',
            children: [
              { label: 'Purchase YYMM', detail: 'e.g. 2403', tone: 'gray' },
            ],
          },
        ],
      },
      {
        label: 'Hardware H',
        tone: 'blue',
        children: [
          {
            label: 'Office O',
            tone: 'gray',
            children: [
              {
                label: '0 Computer equipment',
                tone: 'gray',
                children: [
                  {
                    label: '01 Desktop',
                    detail: 'MAC last 2',
                    tone: 'amber',
                    children: [
                      { label: 'Purchase YYMM', detail: 'e.g. 2403', tone: 'gray' },
                    ],
                  },
                  {
                    label: '02 Laptop',
                    detail: 'SN last 2',
                    tone: 'amber',
                    children: [
                      { label: 'Purchase YYMM', detail: 'e.g. 2403', tone: 'gray' },
                    ],
                  },
                ],
              },
              {
                label: '1 Other electronic',
                detail: '03–09',
                tone: 'gray',
                children: [
                  {
                    label: 'Monitor / Printer',
                    detail: 'Keyboard & mouse / USB / HDD',
                    tone: 'amber',
                    children: [
                      { label: 'Purchase YYMM', detail: 'e.g. 2403', tone: 'gray' },
                    ],
                  },
                  {
                    label: 'ID segment',
                    detail: 'SN last 2',
                    tone: 'amber',
                    children: [
                      { label: 'Purchase YYMM', detail: 'e.g. 2403', tone: 'gray' },
                    ],
                  },
                ],
              },
            ],
          },
          {
            label: 'Network N',
            tone: 'gray',
            children: [
              {
                label: '0 Network equipment',
                tone: 'gray',
                children: [
                  { label: '01 Switch', detail: 'MAC last 2', tone: 'amber' },
                  { label: '02 Router', detail: 'MAC last 2', tone: 'amber' },
                ],
              },
            ],
          },
          {
            label: 'Server S',
            tone: 'gray',
            children: [
              { label: '0 Physical server', detail: '01 Server · SN last 2', tone: 'amber' },
              { label: '1 Storage', detail: '02 NAS storage · SN last 2', tone: 'amber' },
              { label: '2 Virtualization', detail: '03 Virtual machine · Mgmt IP last 2', tone: 'amber' },
            ],
          },
        ],
      },
      {
        label: 'Software SW',
        tone: 'teal',
        children: [
          {
            label: 'O Office software',
            detail: 'Suite / Mail · License No. last 2',
            tone: 'amber',
            children: [
              { label: 'Purchase YYMM', detail: 'e.g. 2403', tone: 'gray' },
            ],
          },
          {
            label: 'D Design software',
            detail: 'Graphic / 3D / Video · License No. last 2',
            tone: 'amber',
            children: [
              { label: 'Purchase YYMM', detail: 'e.g. 2403', tone: 'gray' },
            ],
          },
          {
            label: 'T Utility software',
            detail: 'Dev / Security / Ops · License No. last 2',
            tone: 'amber',
            children: [
              { label: 'Purchase YYMM', detail: 'e.g. 2403', tone: 'gray' },
            ],
          },
        ],
      },
    ],
  },
]
