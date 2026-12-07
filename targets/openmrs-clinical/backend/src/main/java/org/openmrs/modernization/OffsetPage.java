// Represents an offset-based page of records.
// SPDX-FileCopyrightText: Mercedes-Benz Research and Development India Private Limited
// SPDX-License-Identifier: EPL-2.0
package org.openmrs.modernization;

import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;

record OffsetPage(int offset, int size) implements Pageable {
    @Override public int getPageNumber() { return offset / size; }
    @Override public int getPageSize() { return size; }
    @Override public long getOffset() { return offset; }
    @Override public Sort getSort() { return Sort.unsorted(); }
    @Override public Pageable next() { return new OffsetPage(offset + size, size); }
    @Override public Pageable previousOrFirst() { return new OffsetPage(Math.max(0, offset - size), size); }
    @Override public Pageable first() { return new OffsetPage(0, size); }
    @Override public Pageable withPage(int number) { return new OffsetPage(Math.multiplyExact(number, size), size); }
    @Override public boolean hasPrevious() { return offset > 0; }
}
