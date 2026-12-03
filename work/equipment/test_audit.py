from audit import update
history = []
update(history, None, 'A', 'test', 10)
update(history, 'A', 'B', 'test', 20)
assert history == [(None, 'A', 'test', 10), ('A', 'B', 'test', 20)]
try:
    update(history, 'B', '', 'test', 30)
except ValueError:
    pass
else:
    raise AssertionError('invalid edits must be rejected')
assert len(history) == 2
