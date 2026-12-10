import { describe, expect, it } from 'vitest';
import { foreignFolders } from '../apps/desktop/src/main/task-folders';

/**
 * The task names a folder outside the open project ("Open Pencil Mod U0" while "Open Pencil Mod" is open): KAI
 * watches changes, runs its terminal and keeps its notes in the open project only, so work in the other folder
 * looks like no change at all. These are the shapes a task's text comes in, and what the warning is built from.
 */
const SCENARIO_ROOT = 'C:\\Users\\Mega-Mind\\Documents\\WebDev Projects\\Open Pencil Mod';
const SCENARIO_SIBLING = 'c:/users/mega-mind/documents/webdev projects/open pencil mod u0';
const SCENARIO_SIBLING_AS_WRITTEN = 'C:\\Users\\Mega-Mind\\Documents\\WebDev Projects\\Open Pencil Mod U0';

describe('foreignFolders', () => {
  it('finds nothing when the task names only the open project or a folder inside it', () => {
    expect(foreignFolders(`The open project is "${SCENARIO_ROOT}", exactly.`, SCENARIO_ROOT)).toEqual([]);
    expect(foreignFolders('Work in C:\\Users\\mm\\proj\\src and run the tests.', 'C:\\Users\\mm\\proj')).toEqual([]);
    // Windows compares case-insensitively, and both slash directions read alike.
    expect(foreignFolders('Work in c:\\USERS\\MM\\PROJ\\SRC with C:/Users/Mm/Proj/Assets too.', 'C:\\Users\\mm\\proj')).toEqual([]);
  });

  it('treats a sibling whose name starts with the same text as outside', () => {
    // "Open Pencil Mod U0" is not inside "Open Pencil Mod", quoted or bare. A bare path with spaces stops at the
    // first space, so the space-free siblings below read whole in either slash direction.
    expect(foreignFolders(`The real work is in "C:\\Users\\Mega-Mind\\Documents\\WebDev Projects\\Open Pencil Mod U0".`, SCENARIO_ROOT)).toEqual([
      { compared: SCENARIO_SIBLING, asWritten: SCENARIO_SIBLING_AS_WRITTEN },
    ]);
    expect(foreignFolders('The real work is in C:\\Users\\Mega-Mind\\Projects\\ModU0-copy.', 'C:\\Users\\Mega-Mind\\Projects\\Mod')).toEqual([
      { compared: 'c:/users/mega-mind/projects/modu0-copy', asWritten: 'C:\\Users\\Mega-Mind\\Projects\\ModU0-copy' },
    ]);
    expect(foreignFolders('The real work is in C:/Users/Mega-Mind/Projects/ModU0-copy/app.ts.', 'C:\\Users\\Mega-Mind\\Projects\\Mod')).toEqual([
      { compared: 'c:/users/mega-mind/projects/modu0-copy', asWritten: 'C:/Users/Mega-Mind/Projects/ModU0-copy' },
    ]);
  });

  it('reads a quoted path that has spaces', () => {
    expect(foreignFolders('Open `C:\\Users\\Mega-Mind\\My Drafts\\idea notes` and copy the pages.', 'C:\\Users\\mm\\proj')).toEqual([
      { compared: 'c:/users/mega-mind/my drafts/idea notes', asWritten: 'C:\\Users\\Mega-Mind\\My Drafts\\idea notes' },
    ]);
  });

  it('ignores URLs', () => {
    expect(foreignFolders('Read https://example.com/open-pencil/docs and http://localhost:3000/app, then start.', 'C:\\Users\\mm\\proj')).toEqual([]);
    expect(foreignFolders('The docs are at "https://example.com/guide" and that is all.', 'C:\\Users\\mm\\proj')).toEqual([]);
  });

  it('reports the folder of a path that names a file', () => {
    expect(foreignFolders('The failing test is "C:\\Users\\Mega-Mind\\Documents\\WebDev Projects\\Open Pencil Mod U0\\src\\parser.test.ts".', SCENARIO_ROOT)).toEqual([
      { compared: `${SCENARIO_SIBLING}/src`, asWritten: `${SCENARIO_SIBLING_AS_WRITTEN}\\src` },
    ]);
    // A file inside the open project is not a warning, and its folder is the one to compare.
    expect(foreignFolders('The failing test is C:\\Users\\mm\\proj\\src\\parser.test.ts.', 'C:\\Users\\mm\\proj')).toEqual([]);
  });

  it('reads the Git-Bash /c/... form of a Windows path', () => {
    expect(foreignFolders('Run it from `/c/Users/Mega-Mind/Documents/WebDev Projects/Open Pencil Mod U0`.', SCENARIO_ROOT)).toEqual([
      { compared: SCENARIO_SIBLING, asWritten: '/c/Users/Mega-Mind/Documents/WebDev Projects/Open Pencil Mod U0' },
    ]);
    // A Git-Bash path to a file inside the project is not a warning either.
    expect(foreignFolders('Run it from /c/Users/mm/proj/src/app.ts.', 'C:\\Users\\mm\\proj')).toEqual([]);
  });

  it('leaves web routes alone: a path like /api/users is not a folder', () => {
    expect(foreignFolders('Call /api/users and then /v1/models, and add a /login page.', 'C:\\Users\\mm\\proj')).toEqual([]);
    expect(foreignFolders('The route is GET /settings and it returns JSON.', 'C:\\Users\\mm\\proj')).toEqual([]);
  });

  it('still reports paths under the known roots and the Git-Bash drive form', () => {
    expect(foreignFolders('Compare with /home/me/other-project now.', '/home/me/project')).toEqual([
      { compared: '/home/me/other-project', asWritten: '/home/me/other-project' },
    ]);
    expect(foreignFolders('It also lives in /c/Users/x/Other now.', 'C:\\Users\\x\\proj')).toEqual([
      { compared: 'c:/users/x/other', asWritten: '/c/Users/x/Other' },
    ]);
  });

  it('keeps plain POSIX paths under a known root, reports their folder, and is case-sensitive', () => {
    expect(foreignFolders('Compare with /home/mega-mind/notes/todo.md and stop.', '/home/mega-mind/project')).toEqual([
      { compared: '/home/mega-mind/notes', asWritten: '/home/mega-mind/notes' },
    ]);
    expect(foreignFolders('Compare with /home/mega-mind/project/Notes/app.ts and stop.', '/home/mega-mind/project')).toEqual([]);
  });

  it('reports each folder as the task wrote it, in its own casing and slashes', () => {
    expect(foreignFolders('See C:\\Other\\BigProject now.', 'C:\\Users\\mm\\proj')).toEqual([
      { compared: 'c:/other/bigproject', asWritten: 'C:\\Other\\BigProject' },
    ]);
    expect(foreignFolders('See C:/Other/BigProject now.', 'C:\\Users\\mm\\proj')).toEqual([
      { compared: 'c:/other/bigproject', asWritten: 'C:/Other/BigProject' },
    ]);
  });

  it('names each outside folder once, however the task spells it, and reads back the first spelling', () => {
    expect(foreignFolders('See C:\\Other\\one and also c:/OTHER/ONE, then decide.', 'C:\\Users\\mm\\proj')).toEqual([
      { compared: 'c:/other/one', asWritten: 'C:\\Other\\one' },
    ]);
  });

  it('says nothing when the task names no path, and never throws on an empty project', () => {
    expect(foreignFolders('Add a parser for the config file.', 'C:\\Users\\mm\\proj')).toEqual([]);
    expect(foreignFolders('Work in C:\\Other\\one.', '')).toEqual([]);
    expect(foreignFolders('', 'C:\\Users\\mm\\proj')).toEqual([]);
  });
});