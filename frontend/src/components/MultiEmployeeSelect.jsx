import React, { useMemo } from 'react';
import EmployeeSearchSelect from './EmployeeSearchSelect';

export const MAX_ASSIGNEES = 3;
const SLOT_LABELS = ['Primary', '2nd', '3rd'];

export const normalizeAssigneeIds = (value, max = MAX_ASSIGNEES) => {
    const ids = [];
    (Array.isArray(value) ? value : []).forEach((raw) => {
        const id = String(raw ?? '').trim();
        if (id && !ids.includes(id)) ids.push(id);
    });
    return ids.slice(0, max);
};

export const getTaskAssigneeIds = (task) => {
    if (Array.isArray(task?.assigned_employee_ids) && task.assigned_employee_ids.length) {
        return normalizeAssigneeIds(task.assigned_employee_ids);
    }
    return normalizeAssigneeIds(task?.assigned_employee_id ? [task.assigned_employee_id] : []);
};

const MultiEmployeeSelect = ({
    employees = [],
    value = [],
    onChange,
    max = MAX_ASSIGNEES,
    placeholder = 'Search by name or designation',
    inputClassName = '',
    className = '',
    compact = false,
}) => {
    const ids = useMemo(() => normalizeAssigneeIds(value, max), [value, max]);
    const slots = ids.length < max ? [...ids, ''] : ids;

    const handleSlotChange = (index, nextId) => {
        const next = [...ids];
        if (!nextId) {
            next.splice(index, 1);
        } else if (index >= next.length) {
            next.push(String(nextId));
        } else {
            next[index] = String(nextId);
        }
        if (onChange) onChange(normalizeAssigneeIds(next, max));
    };

    return (
        <div className={`flex flex-col gap-1.5 ${className}`}>
            {slots.map((slotId, index) => (
                <div key={`${index}-${slotId}`} className="flex items-center gap-1.5">
                    {!compact && (
                        <span className="w-12 shrink-0 text-[10px] font-black uppercase tracking-wide text-slate-400">
                            {SLOT_LABELS[index]}
                        </span>
                    )}
                    <EmployeeSearchSelect
                        className="flex-1 min-w-0"
                        employees={employees.filter((emp) => {
                            const empId = String(emp.id);
                            return empId === slotId || !ids.includes(empId);
                        })}
                        value={slotId}
                        onChange={(nextId) => handleSlotChange(index, nextId)}
                        placeholder={index === 0 ? placeholder : `Add ${SLOT_LABELS[index]} assignee`}
                        noneLabel="Remove"
                        inputClassName={inputClassName}
                    />
                </div>
            ))}
        </div>
    );
};

export default MultiEmployeeSelect;
