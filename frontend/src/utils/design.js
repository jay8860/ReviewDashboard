// Two designs share one database: this app (the old one) and the plain files under /new/.
// The new design opens unless it was switched off. The choice is remembered on each device.
const KEY = 'design';

const PAGES = {
    '/': 'today',
    '/tasks': 'tasks',
    '/departments': 'departments',
    '/field-visits': 'visits',
    '/todos': 'todos',
    '/planner': 'planner',
    '/analytics': 'trends',
    '/employees': 'officers',
    '/access': 'access',
};

const DETAILS = [
    [/^\/departments\/\d+\/(?:meetings\/\d+\/)?documents\/(\d+)\/analysis/, 'doc-'],
    [/^\/departments\/\d+\/meetings\/(\d+)/, 'meeting-'],
    [/^\/departments\/(\d+)/, 'dept-'],
    [/^\/reviews\/(\d+)/, 'session-'],
];

const read = (key) => {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
};

export const newDesignAddress = (path = '/') => {
    const clean = path.replace(/\/+$/, '') || '/';
    for (const [pattern, page] of DETAILS) {
        const found = clean.match(pattern);
        if (found) return `/new/#${page}${found[1]}`;
    }
    return `/new/#${PAGES[clean] || 'today'}`;
};

export const prefersNewDesign = () => read(KEY) !== 'old' && Boolean(read('token'));

export const switchToNewDesign = () => {
    try {
        localStorage.setItem(KEY, 'new');
    } catch {
        // private window: the new design still opens, the choice is just not remembered
    }
    window.location.assign(newDesignAddress(window.location.pathname));
};
