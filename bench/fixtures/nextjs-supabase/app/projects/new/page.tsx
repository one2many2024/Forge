import { createProjectAction } from './actions.ts'

export default function NewProjectPage() {
  return (
    <>
      <h1>New project</h1>
      <form action={createProjectAction}>
        <label>
          Name
          <input name="name" />
        </label>
        <label>
          Description
          <textarea name="description" />
        </label>
        <button type="submit">Create</button>
      </form>
    </>
  )
}
