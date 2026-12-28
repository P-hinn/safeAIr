import type { LabelBox } from '~/utils/landscapeRoutes'
import type { Edge, Node } from '@xyflow/vue'
import type { BusinessProcess, DataFlowControlStatus, LandscapeLayer } from '~/composables/useProcessMap'

export type LandscapeEdge = Edge<{ path: string; badge?: LabelBox }>

export interface DepartmentTarget { x: number; y: number; width: number; height: number; first: string }

type Department = { name: string; count: number; color: string; initials: string }

export type LandscapeNode =
  | Node<Department, 'department'>
  | Node<Department & { layer: string; target: DepartmentTarget }, 'departmentLabel'>
  | Node<{ id: LandscapeLayer; name: string; hint: string; number: string }, 'landscapeLayer'>
  | Node<{
      process: BusinessProcess
      automationRate: string
      aiShare: string
      dataFlows: number
      externalFlows: number
      openFlows: number | null
      departments: string[]
      compact: boolean
    }, 'landscapeProcess'>
  | Node<{ label: string; tool: string; status: DataFlowControlStatus; inbound: boolean; external: boolean }, 'externalSystem'>

export type LandscapeNodeOf<T extends LandscapeNode['type']> = Extract<LandscapeNode, { type: T }>
