// bench edge case: a named wildcard captures the matched segments as an array and does not match zero segments
'use strict'

var express = require('../')
  , request = require('supertest');

describe('app.router', function(){
  describe('*name', function(){
    it('should capture an array of segments', function(done){
      var app = express();

      app.get('/files/*file', function(req, res){
        res.json(req.params.file);
      });

      request(app)
      .get('/files/a/b.txt')
      .expect(200, ['a', 'b.txt'], function (err) {
        if (err) return done(err);

        request(app)
        .get('/files')
        .expect(404, done);
      })
    })
  })
})
