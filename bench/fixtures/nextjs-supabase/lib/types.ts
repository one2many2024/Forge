export interface Project {
  id: string
  owner_id: string
  name: string
  description: string | null
  created_at: Date
}

export interface Note {
  id: string
  project_id: string
  author_id: string
  body: string
  created_at: Date
  updated_at: Date
  archived_at: Date | null
}

export type MemberRole = 'viewer' | 'editor'
