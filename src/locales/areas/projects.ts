import en from '../en/projects.json' with { type: 'json' };
import { defineArea } from '../area';

export const projectsWords = defineArea('projects', en);
