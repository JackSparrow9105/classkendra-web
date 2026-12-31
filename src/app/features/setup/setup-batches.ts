import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { concat, of } from 'rxjs';
import { catchError, toArray } from 'rxjs/operators';
import { Batch, BatchTeacher, Student } from '../../core/models/models';
import { LabelService, SCHOOL_CLASSES, SECTIONS, schoolGroupName } from '../../core/labels';
import { AuthService } from '../../core/services/auth.service';
import { BatchService } from '../../core/services/batch.service';
import { StudentService } from '../../core/services/student.service';
import { CentreService } from '../../core/services/centre.service';
import { errorMessage } from '../../core/interceptors/auth.interceptor';
import { BottomSheet } from '../../shared/bottom-sheet';
import { Icon } from '../../shared/icon';
import { ToastService } from '../../shared/toast';
import { formatTime } from './time';

@Component({
  selector: 'app-setup-batches',
  imports: [ReactiveFormsModule, RouterLink, Icon, BottomSheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './setup-batches.html',
  styleUrl: './setup.scss',
})
export class SetupBatches {
  private readonly batchService = inject(BatchService);
  private readonly studentService = inject(StudentService);
  private readonly centre = inject(CentreService);
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);
  protected readonly labels = inject(LabelService);
  protected readonly auth = inject(AuthService);

  /** 'manage' when opened from Settings, otherwise it's onboarding step 2. */
  readonly mode = input<string>();
  protected readonly manage = computed(() => this.mode() === 'manage');

  protected readonly dayOptions = ['Mon–Sat', 'Mon–Fri', 'Mon, Wed, Fri', 'Tue, Thu, Sat', 'Sat–Sun', 'Every day'];
  protected readonly classOptions = SCHOOL_CLASSES;
  protected readonly sectionOptions = SECTIONS;
  protected readonly classLabel = (c: string) => (/^\d+$/.test(c) ? `Class ${c}` : c);

  protected readonly batches = signal<Batch[]>([]);
  protected readonly loading = signal(true);
  protected readonly editing = signal<Batch | 'new' | null>(null);
  /** No section is picked by default: many schools (rural ones especially) don't have sections. */
  protected readonly sections = signal<string[]>([]);
  /** Editing a class that has no sections yet: several sections can be picked, and the class is split. */
  protected readonly canSplit = computed(() => {
    const e = this.editing();
    return e === 'new' || (!!e && this.labels.isSchool() && !e.section && !!e.className);
  });
  protected readonly splitting = computed(() => {
    const e = this.editing();
    return !!e && e !== 'new' && this.canSplit() && this.sections().length > 0;
  });
  /** Second step of a split: the students now in the class, and the section the school picked for each. */
  protected readonly step = signal<'edit' | 'assign'>('edit');
  protected readonly splitStudents = signal<Student[]>([]);
  protected readonly assignments = signal<Record<string, string>>({});
  protected readonly assignedCount = computed(() => {
    const a = this.assignments();
    return this.splitStudents().filter((st) => !!a[st.id]).length;
  });
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly submitted = signal(false);
  protected readonly formatTime = formatTime;

  /** Which teacher has which class (Settings › Classes only). null = not loaded, so nothing is shown yet. */
  protected readonly teachers = signal<BatchTeacher[] | null>(null);
  /** The class whose teachers are being chosen, and the teachers ticked so far. */
  protected readonly assigning = signal<Batch | null>(null);
  protected readonly pickedTeachers = signal<string[]>([]);
  /** Class id → "Anita Sharma, Ravi Kumar" */
  private readonly teacherNames = computed(() => {
    const map = new Map<string, string>();
    for (const t of this.teachers() ?? [])
      for (const id of t.batchIds) map.set(id, map.has(id) ? `${map.get(id)}, ${t.name}` : t.name);
    return map;
  });

  /** Coaching batch fields */
  protected readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(60)] }),
    days: new FormControl('Mon–Sat', { nonNullable: true }),
    startTime: new FormControl('16:00', { nonNullable: true }),
    endTime: new FormControl('17:00', { nonNullable: true }),
    className: new FormControl('1', { nonNullable: true }),
  });

  constructor() {
    if (!this.centre.centre()) this.centre.load().subscribe();
    this.reload();
  }

  protected open(b: Batch | 'new'): void {
    this.error.set('');
    this.submitted.set(false);
    this.step.set('edit');
    this.splitStudents.set([]);
    this.assignments.set({});
    if (b === 'new') {
      this.form.reset({ name: '', days: 'Mon–Sat', startTime: '16:00', endTime: '17:00', className: this.nextClass() });
      this.sections.set([]);
    } else {
      this.form.reset({
        name: b.name,
        days: b.days ?? 'Mon–Sat',
        startTime: b.startTime ?? '16:00',
        endTime: b.endTime ?? '17:00',
        className: b.className ?? '1',
      });
      this.sections.set(b.section ? [b.section] : []);
    }
    this.editing.set(b);
  }

  protected teachersOf(b: Batch): string {
    return this.teacherNames().get(b.id) ?? '';
  }

  protected openTeachers(b: Batch): void {
    this.error.set('');
    this.pickedTeachers.set((this.teachers() ?? []).filter((t) => t.batchIds.includes(b.id)).map((t) => t.id));
    this.assigning.set(b);
  }

  protected toggleTeacher(id: string): void {
    this.pickedTeachers.update((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  }

  /** The teacher's other classes, so the owner sees who is already busy. */
  protected otherClasses(t: BatchTeacher): string {
    const here = this.assigning()?.id;
    const names = this.batches().filter((b) => b.id !== here && t.batchIds.includes(b.id)).map((b) => b.name);
    return names.length ? `Also has ${names.join(', ')}` : `No other ${this.labels.l().groupsLower}`;
  }

  protected saveTeachers(): void {
    const batch = this.assigning();
    if (!batch) return;
    this.busy.set(true);
    this.error.set('');
    this.batchService.setTeachers(batch.id, this.pickedTeachers()).subscribe({
      next: () => {
        this.busy.set(false);
        this.assigning.set(null);
        this.toast.show(`Teachers saved for ${batch.name}`);
        this.loadTeachers();
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(errorMessage(e));
      },
    });
  }

  protected toggleSection(s: string): void {
    const multi = this.canSplit();
    this.sections.update((list) =>
      list.includes(s) ? list.filter((x) => x !== s) : multi ? [...list, s].sort() : [s],
    );
    // While splitting a class the class itself can't change (its students stay in that class).
    const e = this.editing();
    if (e && e !== 'new' && this.splitting()) this.form.controls.className.setValue(e.className ?? '1');
  }

  protected assign(studentId: string, section: string): void {
    this.assignments.update((a) => ({ ...a, [studentId]: section }));
  }

  /** "Everyone in A": the school's own choice, made in one tap. */
  protected assignAll(section: string): void {
    this.assignments.set(Object.fromEntries(this.splitStudents().map((st) => [st.id, section])));
  }

  protected backToEdit(): void {
    this.step.set('edit');
    this.error.set('');
  }

  protected save(): void {
    this.submitted.set(true);
    this.error.set('');
    const current = this.editing();
    if (!current) return;
    if (this.labels.isSchool()) this.saveSchool(current);
    else this.saveCoaching(current);
  }

  protected remove(): void {
    const current = this.editing();
    if (!current || current === 'new') return;
    this.batchService.remove(current.id).subscribe({
      next: () => {
        this.editing.set(null);
        this.toast.show(`${current.name} removed`);
        this.reload();
      },
      error: (e) => this.error.set(errorMessage(e)),
    });
  }

  protected finish(): void {
    this.busy.set(true);
    this.centre.completeSetup().subscribe(() => this.router.navigateByUrl('/dashboard'));
  }

  private saveCoaching(current: Batch | 'new'): void {
    const v = this.form.getRawValue();
    if (!v.name.trim()) return;
    if (v.endTime <= v.startTime) {
      this.error.set('End time must be after start time.');
      return;
    }
    const input = { name: v.name.trim(), className: null, section: null, days: v.days, startTime: v.startTime, endTime: v.endTime };
    const call$ = current === 'new' ? this.batchService.create(input) : this.batchService.update(current.id, input);
    this.run(call$, () => this.editing.set(null));
  }

  /** A new class with several sections becomes one group per section ("Class 8 · A", "Class 8 · B"). */
  private saveSchool(current: Batch | 'new'): void {
    const className = this.form.controls.className.value;
    const sections = this.sections();
    const make = (section: string | null) => ({
      name: schoolGroupName(className, section),
      className,
      section,
      days: null,
      startTime: null,
      endTime: null,
    });

    if (current !== 'new' && this.splitting()) {
      this.split(current);
      return;
    }
    if (current !== 'new') {
      this.run(this.batchService.update(current.id, make(sections[0] ?? null)), () => this.editing.set(null));
      return;
    }
    // "Class 1" already exists without sections: add the sections to it, so its students get asked about.
    const plain = this.batches().find((b) => b.className === className && !b.section);
    if (plain && sections.length) {
      this.error.set(`${plain.name} already exists without sections. Close this, tap ${plain.name} and pick its sections there.`);
      return;
    }
    const list = sections.length ? sections : [null];
    const calls = list.map((sec) =>
      this.batchService.create(make(sec)).pipe(catchError((e: unknown) => of(errorMessage(e)))),
    );
    this.busy.set(true);
    concat(...calls).pipe(toArray()).subscribe((results) => {
      this.busy.set(false);
      const failed = results.filter((r): r is string => typeof r === 'string');
      if (failed.length) this.error.set(failed.join(' '));
      if (failed.length < results.length) {
        this.reload();
        if (!failed.length) this.editing.set(null);
      }
    });
  }

  /** Step 1 of a split: if the class has students, ask where each one goes; otherwise split straight away. */
  private split(current: Batch): void {
    if (this.step() === 'assign') {
      this.sendSplit(current);
      return;
    }
    this.busy.set(true);
    this.studentService.list({ batchId: current.id }).subscribe({
      next: (list) => {
        this.busy.set(false);
        this.splitStudents.set(list);
        // Only one section: there's nowhere else to go, so nothing to ask.
        if (list.length === 0 || this.sections().length === 1) {
          const only = this.sections()[0]!;
          this.assignments.set(Object.fromEntries(list.map((st) => [st.id, only])));
          this.sendSplit(current);
        } else {
          this.assignments.set({});
          this.step.set('assign');
        }
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(errorMessage(e));
      },
    });
  }

  private sendSplit(current: Batch): void {
    const className = current.className ?? '1';
    const left = this.splitStudents().length - this.assignedCount();
    if (left > 0) {
      this.error.set(`Pick a section for every student (${left} left).`);
      return;
    }
    const sections = this.sections().map((section) => ({ section, name: schoolGroupName(className, section) }));
    this.busy.set(true);
    this.batchService.splitSections(current.id, { sections, assignments: this.assignments() }).subscribe({
      next: () => {
        this.busy.set(false);
        this.editing.set(null);
        this.toast.show(`${current.name} now has sections ${this.sections().join(', ')}`);
        this.reload();
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(errorMessage(e));
      },
    });
  }

  private run(call$: ReturnType<BatchService['create']>, done: () => void): void {
    this.busy.set(true);
    call$.subscribe({
      next: () => {
        this.busy.set(false);
        done();
        this.reload();
      },
      error: (e) => {
        this.busy.set(false);
        this.error.set(errorMessage(e));
      },
    });
  }

  /** Suggest the class after the last one added. */
  private nextClass(): string {
    const used = this.batches().map((b) => b.className).filter((c): c is string => !!c);
    const last = used.length ? Math.max(...used.map((c) => SCHOOL_CLASSES.indexOf(c))) : -1;
    return SCHOOL_CLASSES[Math.min(last + 1, SCHOOL_CLASSES.length - 1)] ?? '1';
  }

  private reload(): void {
    this.batchService.list().subscribe((list) => {
      this.batches.set(list);
      this.loading.set(false);
      if (this.manage()) this.loadTeachers();
    });
  }

  /** If this fails the page still works; it just doesn't show teachers. */
  private loadTeachers(): void {
    this.batchService.teachers().subscribe({
      next: (list) => this.teachers.set(list),
      error: () => this.teachers.set(null),
    });
  }
}
