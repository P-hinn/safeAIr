import type { Node } from '@xyflow/vue'
import type { BusinessProcess, DataFlowControlStatus, LandscapeLayer } from '~/composables/useProcessMap'

type Department = { name: string; count: number; color: string; initials: string }

export type LandscapeNode =
  | Node<Department, 'department'>
  | Node<Department, 'departmentLabel'>
  | Node<{ id: LandscapeLayer; name: string; hint: string; number: string }, 'landscapeLayer'>
  | Node<{
      process: BusinessProcess
      automationRate: number
      aiShare: number
      dataFlows: number
      externalFlows: number
      openFlows: number
      departments: string[]
      compact: boolean
    }, 'landscapeProcess'>
  | Node<{ label: string; tool: string; status: DataFlowControlStatus; inbound: boolean; external: boolean }, 'externalSystem'>

export type LandscapeNodeOf<T extends LandscapeNode['type']> = Extract<LandscapeNode, { type: T }>
