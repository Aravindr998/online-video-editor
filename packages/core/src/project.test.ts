import { expect, it } from 'vitest'
import { createSequence, parseProject, SCHEMA_VERSION, type Asset, type Project } from './index.ts'

const asset: Asset = {
  id: 'a', name: 'x.mp4', size: 1, width: 1920, height: 1080,
  fps: { num: 60, den: 1 }, durationUs: 1e9, videoCodec: 'avc', audioCodec: 'aac',
}
const highlight = { id: 'h', assetId: 'a', name: 'Fail', inUs: 0, outUs: 1e6 }
const project: Project = {
  schemaVersion: SCHEMA_VERSION, id: 'p', name: 'Stream', updatedAt: 1, assets: { a: asset }, highlights: [highlight],
  sequences: [createSequence(highlight, asset)], facecamCrops: {}, transcripts: {}, library: [], activeAssetId: 'a', activeSequenceId: null, markInUs: null, markOutUs: 5,
}

it('accepts what the editor saves', () => expect(parseProject(structuredClone(project))).toEqual(project))
it('refuses projects from a newer version', () => {
  expect(() => parseProject({ ...project, schemaVersion: SCHEMA_VERSION + 1 })).toThrow(/newer version/)
})
it('refuses damaged projects', () => {
  for (const bad of [undefined, null, {}, { ...project, highlights: undefined }, { ...project, assets: {} }]) {
    expect(() => parseProject(bad)).toThrow(/damaged/)
  }
})
it('opens projects saved before transcripts and the library existed', () => {
  const { transcripts: _, library: __, ...old } = { ...structuredClone(project), schemaVersion: 1 }
  expect(parseProject(old)).toEqual(project)
})
